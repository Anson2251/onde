"use strict";

const ffi = require("onde:ffi");

const libc = ffi.dlopen(ffi.libcName, {
    strlen: { args: [ffi.cstring], ret: ffi.usize },
});

module.exports = {
    strlen: (text) => Number(libc.symbols.strlen(text)),
    close: () => libc.close(),
};
