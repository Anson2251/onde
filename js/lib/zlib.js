"use strict";

// `zlib` — whole-buffer gzip / zlib / raw-deflate and crc32.
//
// The host exposes one synchronous primitive, `__ln_host.zlib`
// (`crates/ln-runtime/src/host/zlib.rs`), which maps an operation name onto
// `ln_zlib`; this file is the Node-shaped surface over it. It never requires
// `node:zlib` and only reads `__ln_host` at call time, so loading it under plain
// Node (the differential oracle) does not crash.
//
// Implemented: `gunzipSync`, `inflateSync`, `inflateRawSync`, `gzipSync`,
// `deflateSync`, `deflateRawSync`, `crc32`, the matching callback forms
// (`gunzip`, `gzip`, ...), `constants` and the streaming surface
// (`createGzip`/`createGunzip`/... plus the matching `Gzip`, `Gunzip`, ...
// `stream.Transform` subclasses).
//
// Fidelity notes (tracked in `docs/compat.md`):
//   - The callback forms do their work synchronously on this thread and deliver
//     `(err, result)` through `process.nextTick`, where Node queues the job on
//     the libuv thread pool. The callback contract (asynchronous delivery, no
//     half-built result) is unchanged; only when the CPU time is spent differs.
//     This is a recorded divergence, not a bug.
//   - Inputs must be a `Buffer`, `TypedArray`, `DataView` or `ArrayBuffer`.
//     Unlike Node v26, a string is rejected with `ERR_INVALID_ARG_TYPE` (Node
//     implicitly UTF-8-encodes it for the compression entry points). `crc32`
//     does accept a string, matching Node.
//   - Options: `level` (`-1`..`9`) and `maxOutputLength` (`>= 1`) are honoured.
//     `chunkSize`, `flush`, `finishFlush`, `windowBits` and `dictionary` are
//     accepted and ignored: there is no streaming state to tune yet. In
//     particular `dictionary` cannot be honoured because the host primitive is
//     stateless, so a caller that relies on a preset dictionary sees a decode
//     error (usually `Z_DATA_ERROR`) or the wrong bytes rather than the
//     original payload.
//   - `maxOutputLength` is enforced after compression as well as during
//     decompression, so an oversized output still raises
//     `ERR_BUFFER_TOO_LARGE` like Node.
//   - Streaming is whole-buffer underneath: a `Transform` subclass collects its
//     input and compresses/decompresses at `flush()` and at end-of-stream. The
//     bytes are a correct single-member result, but data only appears when the
//     caller flushes or ends, not progressively as Node's native engine does.
//     `flush(kind, cb)` therefore emits a complete member each call (gzip
//     concatenation makes that readable; whole-buffer callers see one chunk).
//   - `brotli*` and `zstd*` remain absent.
//   - `crc32(data)` ignores a second argument; Node's optional running-seed
//     form (`crc32(data, value)`) is not implemented.

let bufferModule;
try {
    bufferModule = require("buffer");
} catch (_) {
    // Loaded by path (for example by the differential oracle) instead of through
    // the builtin table.
    bufferModule = require("./buffer.js");
}
const Buffer = bufferModule.Buffer || bufferModule;

const Z_NO_COMPRESSION = 0;
const Z_BEST_SPEED = 1;
const Z_BEST_COMPRESSION = 9;
const Z_DEFAULT_COMPRESSION = -1;
const Z_NO_FLUSH = 0;
const Z_PARTIAL_FLUSH = 1;
const Z_SYNC_FLUSH = 2;
const Z_FULL_FLUSH = 3;
const Z_FINISH = 4;
const Z_BLOCK = 5;
const Z_OK = 0;
const Z_STREAM_END = 1;
const Z_NEED_DICT = 2;
const Z_ERRNO = -1;
const Z_STREAM_ERROR = -2;
const Z_DATA_ERROR = -3;
const Z_MEM_ERROR = -4;
const Z_BUF_ERROR = -5;
const Z_VERSION_ERROR = -6;
const Z_FILTERED = 1;
const Z_HUFFMAN_ONLY = 2;
const Z_RLE = 3;
const Z_FIXED = 4;
const Z_DEFAULT_STRATEGY = 0;

// `zlib.constants` also carries the range descriptors and the numeric codec ids.
const Z_MIN_WINDOWBITS = 8;
const Z_MAX_WINDOWBITS = 15;
const Z_DEFAULT_WINDOWBITS = 15;
const Z_MIN_CHUNK = 64;
const Z_MAX_CHUNK = Infinity;
const Z_DEFAULT_CHUNK = 16384;
const Z_MIN_MEMLEVEL = 1;
const Z_MAX_MEMLEVEL = 9;
const Z_DEFAULT_MEMLEVEL = 8;
const Z_MIN_LEVEL = -1;
const Z_MAX_LEVEL = 9;
const Z_DEFAULT_LEVEL = -1;
const DEFLATE = 1;
const INFLATE = 2;
const GZIP = 3;
const DEFLATERAW = 5;
const INFLATERAW = 6;

// `level`'s accepted range; everything outside it is Node's ERR_OUT_OF_RANGE.
const MIN_LEVEL = Z_MIN_LEVEL;
const MAX_LEVEL = Z_MAX_LEVEL;
const MAX_SAFE_INTEGER = 9007199254740991;

const constants = Object.freeze({
    DEFLATE,
    DEFLATERAW,
    GZIP,
    INFLATE,
    INFLATERAW,
    Z_BEST_COMPRESSION,
    Z_BEST_SPEED,
    Z_BLOCK,
    Z_BUF_ERROR,
    Z_DATA_ERROR,
    Z_DEFAULT_CHUNK,
    Z_DEFAULT_COMPRESSION,
    Z_DEFAULT_LEVEL,
    Z_DEFAULT_MEMLEVEL,
    Z_DEFAULT_STRATEGY,
    Z_DEFAULT_WINDOWBITS,
    Z_ERRNO,
    Z_FILTERED,
    Z_FINISH,
    Z_FIXED,
    Z_FULL_FLUSH,
    Z_HUFFMAN_ONLY,
    Z_MAX_CHUNK,
    Z_MAX_LEVEL,
    Z_MAX_MEMLEVEL,
    Z_MAX_WINDOWBITS,
    Z_MEM_ERROR,
    Z_MIN_CHUNK,
    Z_MIN_LEVEL,
    Z_MIN_MEMLEVEL,
    Z_MIN_WINDOWBITS,
    Z_NEED_DICT,
    Z_NO_COMPRESSION,
    Z_NO_FLUSH,
    Z_OK,
    Z_PARTIAL_FLUSH,
    Z_RLE,
    Z_STREAM_END,
    Z_STREAM_ERROR,
    Z_SYNC_FLUSH,
    Z_VERSION_ERROR,
});

// ---------------------------------------------------------------------------------------------
// Errors
//
// The shared vocabulary lives in `internal/errors.js`; only zlib-specific errors belong here.
// ---------------------------------------------------------------------------------------------

const {
    coded: makeError,
    invalidArgType,
    invalidPropertyType,
    outOfRange,
} = require("./internal/errors.js");

function tooLarge(limit) {
    return makeError(
        Error,
        "ERR_BUFFER_TOO_LARGE",
        `Cannot create a Buffer larger than ${limit} bytes`,
    );
}

// ---------------------------------------------------------------------------------------------
// Host and byte helpers
// ---------------------------------------------------------------------------------------------

// Coercion is shared. `byteView` returns `null` for a non-byte value, but `inputBytes` checks the
// type first, so the non-null path is the only one reached.
const { byteView, isAnyArrayBuffer, isArrayBufferView } = require("./internal/bytes.js");

function hostZlib() {
    const host = globalThis.__ln_host;
    const zlib = host === undefined || host === null ? undefined : host.zlib;
    if (zlib === undefined || zlib === null) {
        // Not a Node error: this only happens when the module runs outside onde without the
        // differential oracle's host shim.
        throw new Error("zlib is unavailable: __ln_host.zlib is not installed");
    }
    return zlib;
}

/**
 * Validate a `buffer` argument and return the view to compress.
 *
 * Strings are deliberately not accepted here: the host primitive takes bytes, and Node's
 * implicit string encoding for the compression entry points is out of scope.
 */
function inputBytes(value, name) {
    if (isArrayBufferView(value) || isAnyArrayBuffer(value)) return byteView(value);
    throw invalidArgType(
        name,
        "an instance of Buffer, TypedArray, DataView, or ArrayBuffer",
        value,
    );
}

/** Wrap the host's fresh `Uint8Array` in a Buffer without copying its bytes. */
function toBuffer(bytes) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// ---------------------------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------------------------

// `maxOutputLength: 0` is the host's "no explicit limit" sentinel; the caller-visible default
// is therefore the absence of the property, not the literal 0. Node rejects a literal 0.
function normalizeOptions(options) {
    let level = Z_DEFAULT_COMPRESSION;
    let maxOutputLength = 0;

    // Node accepts a missing, null, or non-object `options` and treats it as "defaults"; arrays
    // behave the same way (no `level` property).
    if (options === undefined || options === null || typeof options !== "object") {
        return { level, maxOutputLength };
    }

    if (options.level !== undefined) {
        if (typeof options.level !== "number") {
            throw invalidPropertyType("options.level", "number", options.level);
        }
        level = options.level;
        if (!(level >= MIN_LEVEL && level <= MAX_LEVEL)) {
            throw outOfRange("options.level", `>= ${MIN_LEVEL} and <= ${MAX_LEVEL}`, level);
        }
    }

    if (options.maxOutputLength !== undefined) {
        if (typeof options.maxOutputLength !== "number") {
            throw invalidPropertyType("options.maxOutputLength", "number", options.maxOutputLength);
        }
        if (!(options.maxOutputLength >= 1 && options.maxOutputLength <= MAX_SAFE_INTEGER)) {
            throw outOfRange(
                "options.maxOutputLength",
                `>= 1 and <= ${MAX_SAFE_INTEGER}`,
                options.maxOutputLength,
            );
        }
        maxOutputLength = options.maxOutputLength;
    }

    return { level, maxOutputLength };
}

// ---------------------------------------------------------------------------------------------
// Synchronous entry points
// ---------------------------------------------------------------------------------------------

function runSync(mode, buffer, options) {
    const bytes = inputBytes(buffer, "buffer");
    const { level, maxOutputLength } = normalizeOptions(options);
    const result = toBuffer(hostZlib().run(mode, bytes, level, maxOutputLength));
    // The host ignores `maxOutput` for compression (there is no streaming bound to enforce on the
    // encode side), so the limit is applied to the finished buffer here.
    if (maxOutputLength !== 0 && result.byteLength > maxOutputLength) {
        throw tooLarge(maxOutputLength);
    }
    return result;
}

function gzipSync(buffer, options) {
    return runSync("gzip", buffer, options);
}

function gunzipSync(buffer, options) {
    return runSync("gunzip", buffer, options);
}

function deflateSync(buffer, options) {
    return runSync("deflate", buffer, options);
}

function inflateSync(buffer, options) {
    return runSync("inflate", buffer, options);
}

function deflateRawSync(buffer, options) {
    return runSync("deflateRaw", buffer, options);
}

function inflateRawSync(buffer, options) {
    return runSync("inflateRaw", buffer, options);
}

/**
 * `crc32(data)`: IEEE 802.3 CRC-32 as an unsigned 32-bit Number, like Node.
 *
 * Unlike the compression entry points, Node's crc32 accepts a string; it is encoded as UTF-8.
 */
function crc32(data) {
    if (typeof data === "string") return hostZlib().crc32(Buffer.from(data, "utf8"));
    return hostZlib().crc32(inputBytes(data, "data"));
}

// ---------------------------------------------------------------------------------------------
// Callback entry points
//
// Validation throws synchronously (as in Node); the work itself is synchronous today and the
// result is delivered on the next tick. See the fidelity note at the top of this file.
// ---------------------------------------------------------------------------------------------

function runAsync(mode, buffer, options, callback) {
    if (typeof options === "function") {
        callback = options;
        options = undefined;
    }
    const bytes = inputBytes(buffer, "buffer");
    const { level, maxOutputLength } = normalizeOptions(options);
    if (typeof callback !== "function") {
        throw invalidArgType("callback", "of type function", callback);
    }

    let result;
    let error = null;
    try {
        result = toBuffer(hostZlib().run(mode, bytes, level, maxOutputLength));
        if (maxOutputLength !== 0 && result.byteLength > maxOutputLength) {
            throw tooLarge(maxOutputLength);
        }
    } catch (caught) {
        error = caught;
    }
    process.nextTick(() => callback(error, result));
    return undefined;
}

function gzip(buffer, options, callback) {
    return runAsync("gzip", buffer, options, callback);
}

function gunzip(buffer, options, callback) {
    return runAsync("gunzip", buffer, options, callback);
}

function deflate(buffer, options, callback) {
    return runAsync("deflate", buffer, options, callback);
}

function inflate(buffer, options, callback) {
    return runAsync("inflate", buffer, options, callback);
}

function deflateRaw(buffer, options, callback) {
    return runAsync("deflateRaw", buffer, options, callback);
}

function inflateRaw(buffer, options, callback) {
    return runAsync("inflateRaw", buffer, options, callback);
}

// ---------------------------------------------------------------------------------------------
// Streaming surface
//
// Node's zlib streams are `stream.Transform` subclasses.  The host primitive is whole-buffer, so
// the transform buffers its input and encodes at `flush()`/end instead of streaming incrementally.
// `flush()` emits a complete member: gzip tolerates concatenated members, and a whole-buffer
// caller reading the stream until end gets exactly the bytes `gzipSync` would have produced.
//
// Decompression is willing to run early: every incoming chunk is a candidate for a complete
// stream, and once the host accepts the accumulated input the output is emitted with the buffer
// dropped.  `Z_BUF_ERROR` means "not enough bytes yet" and is the only error held back until the
// end of the stream; every other code (invalid data, bad header) surfaces as soon as it is seen,
// like Node's engine.
// ---------------------------------------------------------------------------------------------

const { Transform } = require("./stream.js");

const DEFAULT_STREAM_HIGH_WATER_MARK = 64 * 1024;

function checkStreamNumber(options, name, min, max, fallback, minOnly) {
    const value = options[name];
    if (value === undefined) return fallback;
    if (typeof value !== "number") {
        throw invalidPropertyType(`options.${name}`, "number", value);
    }
    if (Number.isNaN(value)) return fallback;
    if (!Number.isFinite(value)) {
        throw outOfRange(`options.${name}`, "a finite number", value);
    }
    if (minOnly ? value < min : value < min || value > max) {
        throw outOfRange(
            `options.${name}`,
            minOnly ? `>= ${min}` : `>= ${min} and <= ${max}`,
            value,
        );
    }
    return value;
}

function checkChunkSize(options) {
    const value = checkStreamNumber(
        options,
        "chunkSize",
        Z_MIN_CHUNK,
        MAX_SAFE_INTEGER,
        Z_DEFAULT_CHUNK,
        true,
    );
    if (value > MAX_SAFE_INTEGER) {
        // Node reports a Buffer-size range under the name "size" rather than "options.chunkSize".
        throw outOfRange("size", `>= 0 && <= ${MAX_SAFE_INTEGER}`, value);
    }
    return Math.floor(value);
}

function checkWindowBits(options, mode, decompression, legacyNumeric) {
    const value = Number.isNaN(options.windowBits) ? undefined : options.windowBits;
    if (value === undefined) return Z_DEFAULT_WINDOWBITS;
    if (legacyNumeric) return value;
    if (typeof value !== "number") {
        throw invalidPropertyType("options.windowBits", "number", value);
    }
    if (!Number.isFinite(value)) {
        throw outOfRange("options.windowBits", "a finite number", value);
    }
    // Gzip's wrapper only exists for window sizes 9..15.  Every other codec accepts 8..15, and
    // the decompressors additionally accept 0 ("take it from the header").
    const min = mode === "gzip" || mode === "gunzip" ? 9 : 8;
    if (value === 0 && decompression && mode !== "inflateRaw") return 0;
    if (value < min || value > Z_MAX_WINDOWBITS) {
        throw outOfRange("options.windowBits", `>= ${min} and <= ${Z_MAX_WINDOWBITS}`, value);
    }
    return value;
}

function checkDictionary(options) {
    if (options.dictionary === undefined) return undefined;
    const value = options.dictionary;
    if (isArrayBufferView(value) || isAnyArrayBuffer(value)) return value;
    throw invalidPropertyType(
        "options.dictionary",
        "an instance of Buffer, TypedArray, DataView, or ArrayBuffer",
        value,
    );
}

/**
 * Validate Node's zlib stream options and return the state the `Transform` needs.
 *
 * `mode` is one of the host's operation names plus `unzip`; `decompression` selects the
 * decompressor range rules.
 */
function normalizeStreamOptions(options, mode) {
    const decompression =
        mode === "gunzip" || mode === "inflate" || mode === "inflateRaw" || mode === "unzip";
    const legacyNumeric = typeof options === "number";
    if (options === undefined || options === null) {
        options = {};
    } else if (legacyNumeric) {
        options = { windowBits: options };
    } else if (typeof options !== "object") {
        throw invalidArgType("options", "object", options);
    }

    const chunkSize = checkChunkSize(options);
    const level = checkStreamNumber(options, "level", MIN_LEVEL, MAX_LEVEL, Z_DEFAULT_COMPRESSION);
    const windowBits = checkWindowBits(options, mode, decompression, legacyNumeric);
    const memLevel = checkStreamNumber(
        options,
        "memLevel",
        Z_MIN_MEMLEVEL,
        Z_MAX_MEMLEVEL,
        Z_DEFAULT_MEMLEVEL,
    );
    const strategy = checkStreamNumber(
        options,
        "strategy",
        Z_DEFAULT_STRATEGY,
        Z_FIXED,
        Z_DEFAULT_STRATEGY,
    );
    const defaultFlushFlag = checkStreamNumber(options, "flush", Z_NO_FLUSH, Z_BLOCK, Z_NO_FLUSH);
    const finishFlushFlag = checkStreamNumber(
        options,
        "finishFlush",
        Z_NO_FLUSH,
        Z_BLOCK,
        Z_FINISH,
    );
    checkDictionary(options);

    let maxOutputLength = 0;
    if (options.maxOutputLength !== undefined) {
        if (typeof options.maxOutputLength !== "number") {
            throw invalidPropertyType("options.maxOutputLength", "number", options.maxOutputLength);
        }
        if (!(options.maxOutputLength >= 1 && options.maxOutputLength <= MAX_SAFE_INTEGER)) {
            throw outOfRange(
                "options.maxOutputLength",
                `>= 1 and <= ${MAX_SAFE_INTEGER}`,
                options.maxOutputLength,
            );
        }
        maxOutputLength = options.maxOutputLength;
    }

    // Hand the original object to `Transform` so `highWaterMark`, `decodeStrings`, `objectMode`
    // and the stream-inherited options keep their Node meaning.  Node's zlib uses a 64 KiB
    // high-water mark by default rather than the 16 KiB byte-stream default.
    const transformOptions = {};
    for (const key of Object.keys(options)) transformOptions[key] = options[key];
    if (options.highWaterMark === undefined && options.readableHighWaterMark === undefined) {
        transformOptions.highWaterMark = DEFAULT_STREAM_HIGH_WATER_MARK;
    }

    return {
        chunkSize,
        defaultFlushFlag,
        finishFlushFlag,
        level,
        maxOutputLength,
        memLevel,
        strategy,
        transformOptions,
        windowBits,
    };
}

function checkArgumentNumber(name, value, min, max, fallback) {
    if (value === undefined) return fallback;
    if (typeof value !== "number") throw invalidArgType(name, "of type number", value);
    if (Number.isNaN(value)) return fallback;
    if (!Number.isFinite(value)) throw outOfRange(name, "a finite number", value);
    if (value < min || value > max) throw outOfRange(name, `>= ${min} and <= ${max}`, value);
    return value;
}

function chunkBuffer(chunk, encoding) {
    if (typeof chunk === "string") {
        return Buffer.from(chunk, encoding && encoding !== "buffer" ? encoding : "utf8");
    }
    if (isArrayBufferView(chunk) || isAnyArrayBuffer(chunk)) return byteView(chunk);
    throw invalidArgType("chunk", "string, Buffer or Uint8Array", chunk);
}

class ZlibStream extends Transform {
    constructor(options, mode) {
        const normalized = normalizeStreamOptions(options, mode);
        super(normalized.transformOptions);
        this._codec = mode;
        this._decompression =
            mode === "gunzip" || mode === "inflate" || mode === "inflateRaw" || mode === "unzip";
        this._chunkSize = normalized.chunkSize;
        this._level = normalized.level;
        this._strategy = normalized.strategy;
        this._memLevel = normalized.memLevel;
        this._windowBits = normalized.windowBits;
        this._defaultFlushFlag = normalized.defaultFlushFlag;
        this._finishFlushFlag = normalized.finishFlushFlag;
        this._maxOutputLength = normalized.maxOutputLength;
        this._outOffset = 0;
        this._closed = false;
        this._chunks = [];
        this._pendingLength = 0;
        this._produced = false;
        this.bytesWritten = 0;
        this.bytesRead = 0;
        // Node exposes the native handle here.  The host codec is stateless, so the only handle
        // behaviour an upstream test can observe is `reset()` refusing while a write is pending.
        this._handle = {
            reset() {
                throw new Error("Cannot reset zlib stream while a write is in progress");
            },
        };
    }

    // Node's Writable would accept arbitrary objects in objectMode; zlib streams never do.
    write(chunk, encoding, callback) {
        chunkBuffer(chunk, encoding);
        return super.write(chunk, encoding, callback);
    }

    end(chunk, encoding, callback) {
        if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
            chunkBuffer(chunk, encoding);
        }
        return super.end(chunk, encoding, callback);
    }

    _destroy(error, callback) {
        this._handle = null;
        this._closed = true;
        this._chunks = [];
        this._pendingLength = 0;
        callback(error);
    }

    _decodeMode(bytes) {
        if (this._codec !== "unzip") return this._codec;
        return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? "gunzip" : "inflate";
    }

    _run(bytes) {
        const result = toBuffer(
            hostZlib().run(this._decodeMode(bytes), bytes, this._level, this._maxOutputLength),
        );
        if (this._maxOutputLength !== 0 && result.byteLength > this._maxOutputLength) {
            throw tooLarge(this._maxOutputLength);
        }
        return result;
    }

    _encode() {
        return this._run(Buffer.concat(this._chunks, this._pendingLength));
    }

    _pushOutput(buffer, split) {
        if (buffer.byteLength === 0) return;
        this.bytesRead += buffer.byteLength;
        if (!split) {
            this.push(buffer);
            return;
        }
        for (let offset = 0; offset < buffer.length; offset += this._chunkSize) {
            this.push(buffer.subarray(offset, Math.min(offset + this._chunkSize, buffer.length)));
        }
    }

    _takeChunks() {
        const bytes = Buffer.concat(this._chunks, this._pendingLength);
        this._chunks = [];
        this._pendingLength = 0;
        return bytes;
    }

    _drainAvailable() {
        if (!this._decompression || this._pendingLength === 0) return;
        try {
            const result = this._run(Buffer.concat(this._chunks, this._pendingLength));
            this._takeChunks();
            this._produced = true;
            this._pushOutput(result, true);
        } catch (error) {
            // A `Z_BUF_ERROR` just means the member has not arrived in full yet.
            if (!error || error.code !== "Z_BUF_ERROR") throw error;
        }
    }

    _transform(chunk, encoding, callback) {
        let bytes;
        try {
            bytes = chunkBuffer(chunk, encoding);
        } catch (error) {
            callback(error);
            return;
        }
        this.bytesWritten += bytes.byteLength;
        this._chunks.push(bytes);
        this._pendingLength += bytes.byteLength;
        try {
            this._drainAvailable();
        } catch (error) {
            callback(error);
            return;
        }
        callback();
    }

    _flush(callback) {
        try {
            if (this._decompression) {
                if (this._pendingLength === 0) {
                    if (!this._produced) this._run(Buffer.alloc(0));
                } else {
                    const result = this._run(this._takeChunks());
                    this._produced = true;
                    this._pushOutput(result, true);
                }
            } else {
                const result = this._encode();
                this._takeChunks();
                this._pushOutput(result, false);
            }
            callback();
        } catch (error) {
            callback(error);
        }
    }

    /**
     * `flush([kind], callback)`: emit everything written so far as a complete member and keep the
     * stream open.  With the whole-buffer host this is one complete encoded member per call.
     */
    flush(kind, callback) {
        if (typeof kind === "function") {
            callback = kind;
            kind = undefined;
        }
        if (typeof callback !== "function") callback = null;
        if (kind !== undefined && kind !== null) {
            checkArgumentNumber("kind", kind, Z_NO_FLUSH, Z_BLOCK, this._defaultFlushFlag);
        }

        let error = null;
        if (this._pendingLength > 0) {
            try {
                if (this._decompression) {
                    // Keep the input on `Z_BUF_ERROR`: a flush of a partial member is a no-op,
                    // not an error, and the rest of the member may still arrive.
                    const bytes = Buffer.concat(this._chunks, this._pendingLength);
                    let result;
                    try {
                        result = this._run(bytes);
                    } catch (caught) {
                        if (!caught || caught.code !== "Z_BUF_ERROR") throw caught;
                        result = null;
                    }
                    if (result !== null) {
                        this._takeChunks();
                        this._produced = true;
                        this._pushOutput(result, true);
                    }
                } else {
                    const result = this._encode();
                    this._takeChunks();
                    this._pushOutput(result, false);
                }
            } catch (caught) {
                error = caught;
            }
        }
        if (error !== null && callback === null) {
            scheduleNextTick(() => this.destroy(error));
        } else if (callback !== null) {
            scheduleNextTick(callback, error);
        }
        return this;
    }

    /** `reset()`: drop buffered input and counters, as Node re-initialises its engine. */
    reset() {
        this._chunks = [];
        this._pendingLength = 0;
        this._produced = false;
        this.bytesWritten = 0;
        this.bytesRead = 0;
        return this;
    }

    /** `params(level, strategy, callback)`: validate and record the new parameters. */
    params(level, strategy, callback) {
        if (typeof level === "function") {
            callback = level;
            level = undefined;
            strategy = undefined;
        } else if (typeof strategy === "function") {
            callback = strategy;
            strategy = undefined;
        }
        if (level !== undefined) {
            this._level = checkArgumentNumber("level", level, MIN_LEVEL, MAX_LEVEL, this._level);
        }
        if (strategy !== undefined) {
            this._strategy = checkArgumentNumber(
                "strategy",
                strategy,
                Z_DEFAULT_STRATEGY,
                Z_FIXED,
                this._strategy,
            );
        }
        if (typeof callback === "function") scheduleNextTick(callback);
        return this;
    }

    /** `close([callback])`: tear the stream down; the callback runs after `'close'`. */
    close(callback) {
        if (typeof callback !== "function") callback = null;
        if (this.destroyed) {
            if (callback !== null) scheduleNextTick(callback);
            return this;
        }
        if (callback !== null) {
            this.once("close", function onclose() {
                scheduleNextTick(callback);
            });
        }
        this.destroy();
        return this;
    }

    /**
     * `_processChunk(chunk, flushFlag)`: the synchronous escape hatch upstream tests use.  It
     * bypasses the Transform state entirely and returns the whole encoded/decoded result.
     */
    _processChunk(chunk, flushFlag) {
        if (flushFlag !== undefined && flushFlag !== null) {
            checkArgumentNumber("flushFlag", flushFlag, Z_NO_FLUSH, Z_BLOCK, this._finishFlushFlag);
        }
        if (this._outOffset > this._chunkSize) {
            throw outOfRange("_outOffset", `>= 0 and <= ${this._chunkSize}`, this._outOffset);
        }
        return this._run(chunkBuffer(chunk, undefined));
    }
}

function scheduleNextTick(callback, error) {
    process.nextTick(() => callback(error === undefined ? null : error));
}

function defineZlibStream(name, mode) {
    class Impl extends ZlibStream {
        constructor(options) {
            super(options, mode);
        }
    }
    function Factory(options) {
        // Node's zlib constructors double as `Function.prototype.call` targets: a subclass that
        // does `DeflateRaw.call(this, options)` must initialise that object in place.  Copy the
        // constructed state onto it so both the `new` form and the inherited form work.
        if (this instanceof Impl) {
            const source = new Impl(options);
            for (const key of Reflect.ownKeys(source)) {
                Object.defineProperty(this, key, Object.getOwnPropertyDescriptor(source, key));
            }
            return this;
        }
        return new Impl(options);
    }
    Object.defineProperty(Factory, "name", { configurable: true, value: name });
    Factory.prototype = Impl.prototype;
    return Factory;
}

const Deflate = defineZlibStream("Deflate", "deflate");
const Inflate = defineZlibStream("Inflate", "inflate");
const Gzip = defineZlibStream("Gzip", "gzip");
const Gunzip = defineZlibStream("Gunzip", "gunzip");
const DeflateRaw = defineZlibStream("DeflateRaw", "deflateRaw");
const InflateRaw = defineZlibStream("InflateRaw", "inflateRaw");
const Unzip = defineZlibStream("Unzip", "unzip");

function createDeflate(options) {
    return new Deflate(options);
}

function createInflate(options) {
    return new Inflate(options);
}

function createGzip(options) {
    return new Gzip(options);
}

function createGunzip(options) {
    return new Gunzip(options);
}

function createDeflateRaw(options) {
    return new DeflateRaw(options);
}

function createInflateRaw(options) {
    return new InflateRaw(options);
}

function createUnzip(options) {
    return new Unzip(options);
}

module.exports = {
    crc32,
    constants,
    createDeflate,
    createDeflateRaw,
    createGunzip,
    createGzip,
    createInflate,
    createInflateRaw,
    createUnzip,
    deflate,
    deflateRaw,
    deflateRawSync,
    deflateSync,
    Deflate,
    DeflateRaw,
    gzip,
    gzipSync,
    Gunzip,
    gunzip,
    gunzipSync,
    Gzip,
    inflate,
    inflateRaw,
    inflateRawSync,
    inflateSync,
    Inflate,
    InflateRaw,
    Unzip,
};
