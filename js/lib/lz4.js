"use strict";

// `onde:lz4` — fast native LZ4 block compression over `__ln_host.lz4`.
//
// Two surfaces:
//   * `compress(input)` / `decompress(input, { maxOutputLength })` — size-prepended LZ4 block,
//     safe by default against decompression bombs (default 256 MiB cap).
//   * `compressBlock(input)` / `decompressBlock(input, uncompressedSize)` — raw LZ4 block for
//     interop with external C/Rust/DB payloads that store the uncompressed length out-of-band.

const { Buffer } = require("buffer");
const { invalidArgType, outOfRange } = require("internal/errors");

const hostLz4 = (() => {
    const host = globalThis.__ln_host;
    return host === undefined || host === null ? undefined : host.lz4;
})();

const DEFAULT_MAX_OUTPUT = 256 * 1024 * 1024;

function ensureHost() {
    if (hostLz4 === undefined || hostLz4 === null) {
        throw new Error("onde:lz4 is not available in this build");
    }
    return hostLz4;
}

function toBytes(input) {
    if (typeof input === "string") return Buffer.from(input, "utf8");
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    throw invalidArgType(
        "input",
        "string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer",
        input,
    );
}

function toBuffer(u8) {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
}

function validateNonNegativeInt(name, value) {
    if (typeof value !== "number") {
        throw invalidArgType(name, "number", value);
    }
    if (!Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
        throw outOfRange(name, `>= 0 && <= ${Number.MAX_SAFE_INTEGER}`, value);
    }
    return value;
}

function compress(input) {
    return toBuffer(ensureHost().compress(toBytes(input)));
}

function decompress(input, options = undefined) {
    let maxOutputLength = DEFAULT_MAX_OUTPUT;
    if (options !== undefined && options !== null) {
        if (typeof options !== "object") {
            throw invalidArgType("options", "Object", options);
        }
        if (options.maxOutputLength !== undefined) {
            maxOutputLength = validateNonNegativeInt(
                "options.maxOutputLength",
                options.maxOutputLength,
            );
        }
    }
    return toBuffer(ensureHost().decompress(toBytes(input), maxOutputLength));
}

function compressBlock(input) {
    return toBuffer(ensureHost().compressBlock(toBytes(input)));
}

function decompressBlock(input, uncompressedSize) {
    const size = validateNonNegativeInt("uncompressedSize", uncompressedSize);
    return toBuffer(ensureHost().decompressBlock(toBytes(input), size));
}

module.exports = {
    compress,
    decompress,
    compressBlock,
    decompressBlock,
};
