"use strict";

const path = require("path");
const ffi = require("onde:ffi");
const plugin = require("onde:plugin");

const ext = process.platform === "darwin" ? "dylib" : "so";
const dir = plugin.resolve("@test/c-math");
const lib = ffi.dlopen(path.join(dir, "lib", `libc_math.${ext}`), {
    c_add: { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
    c_mul: { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
});

module.exports = {
    add: (a, b) => lib.symbols.c_add(a, b),
    mul: (a, b) => lib.symbols.c_mul(a, b),
    close: () => lib.close(),
};
