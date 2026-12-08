"use strict";

// Thin JS wrapper over `host.zlib.{init, push, finish, close}` (M11 WP6).
//
// Each handle wraps a Rust `ln_zlib::Inflater` or `Deflater` stored in the isolate's host table.
// `close()` is idempotent and releases the Rust state immediately; isolate teardown clears any
// handle whose JS wrapper was dropped without an explicit close.

const hostZlib = (() => {
    const host = globalThis.__ln_host;
    return host === undefined || host === null ? undefined : host.zlib;
})();

const DEFAULT_MAX_OUTPUT = 4 * 1024 * 1024;

function ensureHost() {
    if (hostZlib === undefined || typeof hostZlib.init !== "function") {
        throw new Error("onde: streaming zlib host is unavailable");
    }
    return hostZlib;
}

class ZlibStreamHandle {
    constructor(mode, format, level, maxOutput) {
        const host = ensureHost();
        this._host = host;
        this._closed = false;
        this._id = host.init({
            mode,
            format,
            level,
            maxOutput: maxOutput === undefined ? DEFAULT_MAX_OUTPUT : maxOutput,
        });
    }

    push(bytes) {
        if (this._closed) return new Uint8Array(0);
        return this._host.push(this._id, bytes);
    }

    finish() {
        if (this._closed) return new Uint8Array(0);
        try {
            return this._host.finish(this._id);
        } finally {
            this.close();
        }
    }

    close() {
        if (this._closed) return;
        this._closed = true;
        this._host.close(this._id);
    }
}

function createInflater(format, maxOutput) {
    return new ZlibStreamHandle("inflate", format, -1, maxOutput);
}

function createDeflater(format, level, maxOutput) {
    return new ZlibStreamHandle("deflate", format, level === undefined ? -1 : level, maxOutput);
}

module.exports = {
    createInflater,
    createDeflater,
    DEFAULT_MAX_OUTPUT,
};
