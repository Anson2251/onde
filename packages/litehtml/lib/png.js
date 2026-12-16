"use strict";

// Thin bridge to the Rust PNG renderer. Layout, rasterization and PNG
// compression happen in native memory; only the compressed image bytes cross
// into JavaScript.

const ffi = require("onde:ffi");
const { symbols } = require("./binding");

function renderPngNative(handle, width, height, scrollTop, scale, fullPage) {
    const lengthSlot = ffi.ref(ffi.usize);
    let ptr = null;
    try {
        ptr = symbols.onde_lh_render_png(
            handle,
            width,
            height,
            scrollTop,
            scale,
            fullPage ? 1 : 0,
            lengthSlot,
        );
        if (!ptr || ptr.address === 0n) {
            throw new Error("@onde/litehtml: PNG encoding failed");
        }
        const length = Number(lengthSlot.value);
        if (!Number.isSafeInteger(length) || length <= 0) {
            throw new Error("@onde/litehtml: PNG encoder returned an invalid length");
        }
        const view = new Uint8Array(ffi.toArrayBuffer(ptr, 0, length));
        return Uint8Array.from(view);
    } finally {
        if (ptr && ptr.address !== 0n) {
            symbols.onde_lh_free_png_buffer(ptr, lengthSlot.value);
        }
        lengthSlot.free();
    }
}

module.exports = { renderPngNative };
