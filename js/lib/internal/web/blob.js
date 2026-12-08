"use strict";

// WHATWG `Blob` and `File` (M11 WP3).
//
// A `Blob` owns one immutable `Uint8Array` backing; `slice()` shares a subarray view without
// copying, while `arrayBuffer()`/`bytes()` return fresh copies so caller mutations cannot alter
// the Blob's bytes. `stream()` returns a WHATWG byte `ReadableStream` emitting 64 KiB slices.
// No file backing and no object-URL registry (D90).

const { encodeUTF8, decodeUTF8 } = require("internal/textcodec");
const { invalidArgType, invalidArgValue } = require("internal/errors");

let webStreams = null;
function loadWebStreams() {
    if (webStreams === null) {
        webStreams = require("internal/web/streams");
    }
    return webStreams;
}

const STREAM_CHUNK_SIZE = 64 * 1024;
const kBytes = Symbol("onde.blob.bytes");

function normalizeType(input) {
    if (input === undefined) return "";
    const str = `${input}`;
    for (let i = 0; i < str.length; i += 1) {
        const code = str.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) return "";
    }
    return str.toLowerCase();
}

function normalizeEndings(str, endings) {
    if (endings !== "native") return str;
    // On POSIX (macOS/Linux) native line ending is LF; normalize CRLF and lone CR to LF.
    return str.replace(/\r\n?/g, "\n");
}

function collectParts(parts, endings) {
    if (parts === undefined) return new Uint8Array(0);
    if (
        parts === null ||
        typeof parts !== "object" ||
        typeof parts[Symbol.iterator] !== "function"
    ) {
        throw invalidArgType("sources", "iterable", parts);
    }

    const chunks = [];
    let total = 0;
    for (const part of parts) {
        let bytes;
        if (part instanceof Blob) {
            bytes = part[kBytes];
        } else if (part instanceof Uint8Array) {
            bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
        } else if (ArrayBuffer.isView(part)) {
            bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
        } else if (part instanceof ArrayBuffer) {
            bytes = new Uint8Array(part);
        } else {
            const text = normalizeEndings(`${part}`, endings);
            bytes = encodeUTF8(text);
        }
        if (bytes.byteLength > 0) {
            chunks.push(bytes);
            total += bytes.byteLength;
        }
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
        out.set(chunks[i], offset);
        offset += chunks[i].byteLength;
    }
    return out;
}

function clampSliceIndex(index, size) {
    if (index === undefined) return undefined;
    const num = Math.trunc(Number(index));
    if (Number.isNaN(num)) return 0;
    if (num < 0) return Math.max(size + num, 0);
    return Math.min(num, size);
}

class Blob {
    constructor(sources = [], options = undefined) {
        if (options !== undefined && options !== null && typeof options !== "object") {
            throw invalidArgType("options", "Object", options);
        }
        const opts = options === undefined || options === null ? {} : options;
        const endings = opts.endings === undefined ? "transparent" : `${opts.endings}`;
        if (endings !== "transparent" && endings !== "native") {
            throw invalidArgValue("options.endings", endings, "must be 'transparent' or 'native'");
        }
        this[kBytes] = collectParts(sources, endings);
        this._type = normalizeType(opts.type);
    }

    get size() {
        return this[kBytes].byteLength;
    }

    get type() {
        return this._type;
    }

    slice(start = 0, end = this.size, contentType = "") {
        const size = this.size;
        const relativeStart = start === undefined ? 0 : clampSliceIndex(start, size);
        const relativeEnd = end === undefined ? size : clampSliceIndex(end, size);
        const span = Math.max(relativeEnd - relativeStart, 0);

        const sliced = Object.create(Blob.prototype);
        sliced[kBytes] = this[kBytes].subarray(relativeStart, relativeStart + span);
        sliced._type = normalizeType(contentType);
        return sliced;
    }

    async arrayBuffer() {
        const bytes = this[kBytes];
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy.buffer;
    }

    async bytes() {
        const bytes = this[kBytes];
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return copy;
    }

    async text() {
        return decodeUTF8(this[kBytes]);
    }

    stream() {
        const { ReadableStream } = loadWebStreams();
        const bytes = this[kBytes];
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

    get [Symbol.toStringTag]() {
        return "Blob";
    }
}

class File extends Blob {
    constructor(sources, fileName, options = undefined) {
        if (arguments.length < 2) {
            throw new TypeError(
                `Failed to construct 'File': 2 arguments required, but only ${arguments.length} present.`,
            );
        }
        super(sources, options);
        const opts = options === undefined || options === null ? {} : options;
        this._name = `${fileName}`;
        if (opts.lastModified === undefined) {
            this._lastModified = Date.now();
        } else {
            const lm = Number(opts.lastModified);
            this._lastModified = Number.isFinite(lm) ? Math.trunc(lm) : 0;
        }
    }

    get name() {
        return this._name;
    }

    get lastModified() {
        return this._lastModified;
    }

    get [Symbol.toStringTag]() {
        return "File";
    }
}

function getBlobBytes(blob) {
    return blob[kBytes];
}

function createBlobFromBytes(bytes, type) {
    const view =
        bytes instanceof Uint8Array
            ? bytes
            : new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength);
    const blob = Object.create(Blob.prototype);
    blob[kBytes] = view;
    blob._type = normalizeType(type);
    return blob;
}

module.exports = {
    Blob,
    File,
    getBlobBytes,
    createBlobFromBytes,
};
