"use strict";

// Shared WHATWG Body extraction, stream wrapping, consume methods, and cloning (M11 WP4).
//
// Used by both `Request` and `Response`. Buffered body sources keep their backing `Uint8Array`
// snapshot so `fetch` can send an exact `Content-Length` and replay across 307/308 redirects,
// while exposing a byte `ReadableStream` on `.body` that respects locking, `bodyUsed`, and
// `clone()` via `tee()`.

const { ReadableStream } = require("internal/web/streams");
const { Blob, getBlobBytes, createBlobFromBytes } = require("internal/web/blob");
const { FormData, serializeFormData, parseFormData } = require("internal/web/formdata");
const { encodeUTF8, decodeUTF8 } = require("internal/textcodec");

const STREAM_CHUNK_SIZE = 64 * 1024;

function streamFromBytes(bytes) {
    let offset = 0;
    return new ReadableStream({
        type: "bytes",
        autoAllocateChunkSize: STREAM_CHUNK_SIZE,
        pull(controller) {
            if (offset >= bytes.byteLength) {
                controller.close();
                if (controller.byobRequest) controller.byobRequest.respond(0);
                return;
            }
            const byob = controller.byobRequest;
            if (byob && byob.view) {
                const view = byob.view;
                const take = Math.min(view.byteLength, bytes.byteLength - offset);
                const target = new Uint8Array(view.buffer, view.byteOffset, take);
                target.set(bytes.subarray(offset, offset + take));
                offset += take;
                byob.respond(take);
                if (offset >= bytes.byteLength) controller.close();
                return;
            }
            const end = Math.min(offset + STREAM_CHUNK_SIZE, bytes.byteLength);
            const chunk = new Uint8Array(end - offset);
            chunk.set(bytes.subarray(offset, end));
            offset = end;
            controller.enqueue(chunk);
            if (offset >= bytes.byteLength) controller.close();
        },
    });
}

function isReadableStreamLike(value) {
    return value instanceof ReadableStream;
}

function extractBody(object, keepalive = false) {
    if (object === null || object === undefined) {
        return { body: null, contentType: null };
    }

    let source = null;
    let length = null;
    let contentType = null;
    let stream = null;

    if (typeof object === "string") {
        source = encodeUTF8(object);
        length = source.byteLength;
        contentType = "text/plain;charset=UTF-8";
    } else if (object instanceof URLSearchParams) {
        source = encodeUTF8(object.toString());
        length = source.byteLength;
        contentType = "application/x-www-form-urlencoded;charset=UTF-8";
    } else if (object instanceof Blob) {
        const raw = getBlobBytes(object);
        source = new Uint8Array(raw.byteLength);
        source.set(raw);
        length = source.byteLength;
        contentType = object.type || null;
    } else if (object instanceof FormData) {
        const serialized = serializeFormData(object);
        source = serialized.bytes;
        length = source.byteLength;
        contentType = serialized.contentType;
    } else if (object instanceof ArrayBuffer) {
        source = new Uint8Array(object.byteLength);
        source.set(new Uint8Array(object));
        length = source.byteLength;
    } else if (ArrayBuffer.isView(object)) {
        // Copy into a plain Uint8Array so later mutation of the caller's Buffer/view cannot
        // change bytes already queued for the body stream (m11-plan §6.2).
        source = new Uint8Array(object.byteLength);
        source.set(new Uint8Array(object.buffer, object.byteOffset, object.byteLength));
        length = source.byteLength;
    } else if (isReadableStreamLike(object)) {
        if (keepalive) {
            throw new TypeError("keepalive cannot be used with a ReadableStream body.");
        }
        if (object.locked) {
            throw new TypeError("Body is unusable: ReadableStream is locked.");
        }
        stream = object;
    } else {
        source = encodeUTF8(`${object}`);
        length = source.byteLength;
        contentType = "text/plain;charset=UTF-8";
    }

    if (stream === null) {
        stream = streamFromBytes(source);
    }

    return {
        body: {
            stream,
            source,
            length,
            disturbed: false,
        },
        contentType,
    };
}

function isBodyDisturbedOrLocked(bodyState) {
    if (bodyState === null) return false;
    return bodyState.disturbed || bodyState.stream.locked;
}

function cloneBody(bodyState) {
    if (bodyState === null) return null;
    if (isBodyDisturbedOrLocked(bodyState)) {
        throw new TypeError("Body has already been used.");
    }
    const [branch1, branch2] = bodyState.stream.tee();
    bodyState.stream = branch1;
    return {
        stream: branch2,
        source: bodyState.source,
        length: bodyState.length,
        disturbed: false,
    };
}

async function readBodyBytes(bodyState) {
    if (bodyState === null) return new Uint8Array(0);
    if (bodyState.disturbed || bodyState.stream.locked) {
        throw new TypeError("Body is unusable: Body has already been read");
    }
    bodyState.disturbed = true;

    const reader = bodyState.stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            let bytes;
            if (value instanceof Uint8Array) {
                bytes = value;
            } else if (ArrayBuffer.isView(value)) {
                bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            } else if (value instanceof ArrayBuffer) {
                bytes = new Uint8Array(value);
            } else {
                throw new TypeError("ReadableStream chunk is not a Uint8Array");
            }
            if (bytes.byteLength > 0) {
                chunks.push(bytes);
                total += bytes.byteLength;
            }
        }
    } finally {
        reader.releaseLock();
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
        out.set(chunks[i], offset);
        offset += chunks[i].byteLength;
    }
    return out;
}

function stripUtf8Bom(bytes) {
    if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return bytes.subarray(3);
    }
    return bytes;
}

async function json() {
    const text = await this.text();
    return JSON.parse(text);
}

function installBodyMixin(proto, getBodyState, getContentType) {
    Object.defineProperties(proto, {
        body: {
            configurable: true,
            enumerable: true,
            get() {
                const state = getBodyState(this);
                return state === null ? null : state.stream;
            },
        },
        bodyUsed: {
            configurable: true,
            enumerable: true,
            get() {
                const state = getBodyState(this);
                return isBodyDisturbedOrLocked(state);
            },
        },
    });

    proto.arrayBuffer = async function arrayBuffer() {
        const bytes = await readBodyBytes(getBodyState(this));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    };

    proto.bytes = async function bytes() {
        return readBodyBytes(getBodyState(this));
    };

    proto.text = async function text() {
        const bytes = await readBodyBytes(getBodyState(this));
        return decodeUTF8(stripUtf8Bom(bytes));
    };

    proto.json = json;

    proto.blob = async function blob() {
        const bytes = await readBodyBytes(getBodyState(this));
        const ct = getContentType(this) || "";
        return createBlobFromBytes(bytes, ct);
    };

    proto.formData = async function formData() {
        const ct = getContentType(this) || "";
        const bytes = await readBodyBytes(getBodyState(this));
        return parseFormData(bytes, ct);
    };
}

module.exports = {
    extractBody,
    cloneBody,
    isBodyDisturbedOrLocked,
    readBodyBytes,
    installBodyMixin,
    streamFromBytes,
};
