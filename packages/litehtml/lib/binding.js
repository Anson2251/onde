"use strict";

// Native library resolution and FFI declarations for @onde/litehtml.
// This module only wraps the HTML renderer's small C ABI.

const path = require("path");
const ffi = require("onde:ffi");

const PLUGIN_ID = "@onde/litehtml";
const DOC = ffi.Ptr;

function defaultLibFilename() {
    if (process.platform === "darwin") return "libonde_litehtml.dylib";
    if (process.platform === "win32") return "onde_litehtml.dll";
    return "libonde_litehtml.so";
}

function resolveLibPath() {
    if (process.env.ONDE_LITEHTML_LIB) {
        return path.resolve(process.env.ONDE_LITEHTML_LIB);
    }

    try {
        const plugin = require("onde:plugin");
        const dir = plugin.resolve(PLUGIN_ID);
        const manifest = plugin.manifest(PLUGIN_ID);
        const rel =
            manifest &&
            manifest.artifacts &&
            manifest.artifacts.native &&
            manifest.artifacts.native.dylib;
        if (rel) {
            return path.join(dir, rel);
        }
        return path.join(dir, "lib", defaultLibFilename());
    } catch (error) {
        if (!error || error.code !== "ERR_PLUGIN_NOT_FOUND") {
            throw error;
        }
    }

    // Local development fallback when required directly from repository source.
    return path.resolve(__dirname, "..", "lib", defaultLibFilename());
}

const SYMBOLS = {
    onde_lh_create: { args: [], ret: ffi.Ptr },
    onde_lh_destroy: { args: [DOC], ret: ffi.voidType },
    onde_lh_set_html: { args: [DOC, ffi.cstring, ffi.cstring], ret: ffi.i32 },
    onde_lh_render: {
        args: [DOC, ffi.f32, ffi.f32, ffi.f32, ffi.f32],
        ret: ffi.i32,
    },
    onde_lh_render_premultiplied: {
        args: [DOC, ffi.f32, ffi.f32, ffi.f32, ffi.f32],
        ret: ffi.i32,
    },
    onde_lh_pixels: { args: [DOC], ret: ffi.Ptr },
    onde_lh_pixel_width: { args: [DOC], ret: ffi.u32 },
    onde_lh_pixel_height: { args: [DOC], ret: ffi.u32 },
    onde_lh_content_width: { args: [DOC], ret: ffi.f32 },
    onde_lh_content_height: { args: [DOC], ret: ffi.f32 },
    onde_lh_scroll_top: { args: [DOC], ret: ffi.f32 },
    onde_lh_click: { args: [DOC, ffi.f32, ffi.f32], ret: ffi.cstring },
    onde_lh_mouse_down: { args: [DOC, ffi.f32, ffi.f32, ffi.u32], ret: ffi.i32 },
    onde_lh_mouse_up: { args: [DOC, ffi.f32, ffi.f32, ffi.u32], ret: ffi.cstring },
    onde_lh_double_click: { args: [DOC, ffi.f32, ffi.f32, ffi.u32], ret: ffi.i32 },
    onde_lh_select_line: { args: [DOC, ffi.f32, ffi.f32], ret: ffi.i32 },
    onde_lh_select_all: { args: [DOC], ret: ffi.i32 },
    onde_lh_clear_selection: { args: [DOC], ret: ffi.i32 },
    onde_lh_selection_text: { args: [DOC], ret: ffi.cstring },
    onde_lh_hover: { args: [DOC, ffi.f32, ffi.f32], ret: ffi.cstring },
    onde_lh_error: { args: [DOC], ret: ffi.cstring },
    onde_lh_render_png: {
        args: [DOC, ffi.f32, ffi.f32, ffi.f32, ffi.f32, ffi.i32, ffi.Ptr],
        ret: ffi.Ptr,
    },
    onde_lh_free_png_buffer: { args: [ffi.Ptr, ffi.usize], ret: ffi.voidType },
};

const libPath = resolveLibPath();
const lib = ffi.dlopen(libPath, SYMBOLS);

module.exports = {
    PLUGIN_ID,
    libPath,
    lib,
    symbols: lib.symbols,
};
