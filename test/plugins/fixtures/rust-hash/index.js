"use strict";

const path = require("path");
const ffi = require("onde:ffi");
const plugin = require("onde:plugin");

const ext = process.platform === "darwin" ? "dylib" : "so";
const dir = plugin.resolve("@test/rust-hash");
const lib = ffi.dlopen(path.join(dir, "lib", `librust_hash.${ext}`), {
    rust_fnv1a: { args: [ffi.buffer, ffi.buffer_length], ret: ffi.u64 },
});

module.exports = {
    fnv1a(input) {
        const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
        return lib.symbols.rust_fnv1a(buf, buf.length);
    },
    close: () => lib.close(),
};
