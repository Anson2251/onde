"use strict";

// WHATWG `CompressionStream` and `DecompressionStream` over `internal/zlib-stream` (M11 WP2).
//
// Formats are Node/WHATWG's three CompressionFormat values: `"gzip"`, `"deflate"` (zlib-wrapped),
// and `"deflate-raw"` (raw DEFLATE). Each stream holds one Rust handle in the isolate's zlib table
// and releases it on finish or error.

const { TransformStream } = require("internal/web/streams");
const { createInflater, createDeflater } = require("internal/zlib-stream");
const { coded: codedError } = require("internal/errors");

const FORMAT_MAP = {
    gzip: "gzip",
    deflate: "zlib",
    "deflate-raw": "raw",
};

function resolveFormat(ctorName, format) {
    const key = String(format);
    const mapped = FORMAT_MAP[key];
    if (mapped === undefined) {
        throw codedError(
            TypeError,
            "ERR_INVALID_ARG_VALUE",
            `Failed to construct '${ctorName}': 1st argument '${key}' is not a valid enum value of type CompressionFormat.`,
        );
    }
    return mapped;
}

function toBytes(chunk) {
    if (chunk instanceof Uint8Array) return chunk;
    if (ArrayBuffer.isView(chunk)) {
        return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    }
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
    throw codedError(
        TypeError,
        "ERR_INVALID_ARG_TYPE",
        "The chunk argument must be an instance of ArrayBuffer or ArrayBufferView",
    );
}

function wrapDecompressError(cause) {
    const error = new TypeError(cause && cause.message ? cause.message : "", { cause });
    if (cause && typeof cause.code === "string") error.code = cause.code;
    return error;
}

class CompressionStream {
    constructor(format) {
        const mapped = resolveFormat("CompressionStream", format);
        const handle = createDeflater(mapped);

        this._transform = new TransformStream({
            transform(chunk, controller) {
                try {
                    const bytes = toBytes(chunk);
                    const out = handle.push(bytes);
                    if (out.byteLength > 0) controller.enqueue(out);
                } catch (error) {
                    handle.close();
                    throw error;
                }
            },
            flush(controller) {
                try {
                    const out = handle.finish();
                    if (out.byteLength > 0) controller.enqueue(out);
                } finally {
                    handle.close();
                }
            },
            cancel() {
                handle.close();
            },
        });
    }

    get readable() {
        return this._transform.readable;
    }

    get writable() {
        return this._transform.writable;
    }

    get [Symbol.toStringTag]() {
        return "CompressionStream";
    }
}

class DecompressionStream {
    constructor(format) {
        const mapped = resolveFormat("DecompressionStream", format);
        const handle = createInflater(mapped);

        this._transform = new TransformStream({
            transform(chunk, controller) {
                let bytes;
                try {
                    bytes = toBytes(chunk);
                } catch (error) {
                    handle.close();
                    throw error;
                }
                try {
                    const out = handle.push(bytes);
                    if (out.byteLength > 0) controller.enqueue(out);
                } catch (error) {
                    handle.close();
                    throw wrapDecompressError(error);
                }
            },
            flush(controller) {
                try {
                    const out = handle.finish();
                    if (out.byteLength > 0) controller.enqueue(out);
                } catch (error) {
                    throw wrapDecompressError(error);
                } finally {
                    handle.close();
                }
            },
            cancel() {
                handle.close();
            },
        });
    }

    get readable() {
        return this._transform.readable;
    }

    get writable() {
        return this._transform.writable;
    }

    get [Symbol.toStringTag]() {
        return "DecompressionStream";
    }
}

module.exports = {
    CompressionStream,
    DecompressionStream,
};
