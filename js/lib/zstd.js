"use strict";

// `onde:zstd` — synchronous zstd compression over `__ln_host.zstd` (ADR-0012 / M12).
//
// Exposes `compress(input, { level })` and `decompress(input, { maxOutputLength })` returning Node
// `Buffer`s. Decompression enforces a default 256 MiB cap before unbounded allocation.

const { Buffer } = require("buffer");
const { invalidArgType, outOfRange } = require("internal/errors");

const hostZstd = (() => {
    const host = globalThis.__ln_host;
    return host === undefined || host === null ? undefined : host.zstd;
})();

const DEFAULT_LEVEL = 3;
const MIN_LEVEL = 1;
const MAX_LEVEL = 22;
const DEFAULT_MAX_OUTPUT = 256 * 1024 * 1024;

function ensureHost() {
    if (hostZstd === undefined || hostZstd === null) {
        throw new Error(
            "onde:zstd is not available: the `zstd` feature is not enabled in this build",
        );
    }
    return hostZstd;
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

function validateLevel(value) {
    if (typeof value !== "number") {
        throw invalidArgType("options.level", "number", value);
    }
    if (!Number.isInteger(value) || value < MIN_LEVEL || value > MAX_LEVEL) {
        throw outOfRange("options.level", `>= ${MIN_LEVEL} && <= ${MAX_LEVEL}`, value);
    }
    return value;
}

function compress(input, options = undefined) {
    let level = DEFAULT_LEVEL;
    if (options !== undefined && options !== null) {
        if (typeof options !== "object") {
            throw invalidArgType("options", "Object", options);
        }
        if (options.level !== undefined) {
            level = validateLevel(options.level);
        }
    }
    return toBuffer(ensureHost().compress(toBytes(input), level));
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

module.exports = {
    compress,
    decompress,
};
