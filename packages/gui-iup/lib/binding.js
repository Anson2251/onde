"use strict";

// Native library resolution and safe FFI declarations for @onde/gui-iup (ADR-0017).
//
// Invariants enforced here:
//   1. `IupSetAttribute` is NEVER declared (it stores raw caller pointers that dangle
//      after temporary FFI buffers are freed); every attribute write goes through
//      `IupStoreAttribute`, which copies.
//   2. `IupMainLoop` and `IupLoopStepWait` are NEVER declared; onde:loop owns scheduling.
//   3. Native library path is resolved via onde:plugin.manifest() + onde:plugin.resolve()
//      rather than hardcoding platform filenames or __dirname.

const path = require("path");
const ffi = require("onde:ffi");

const PLUGIN_ID = "@onde/gui-iup";
const IH = ffi.Ptr;

// IUP return codes and popup/show position constants (iup.h).
const constants = Object.freeze({
    IUP_ERROR: 1,
    IUP_NOERROR: 0,
    IUP_OPENED: -1,
    IUP_IGNORE: -1,
    IUP_DEFAULT: -2,
    IUP_CLOSE: -3,
    IUP_CONTINUE: -4,
    IUP_CENTER: 0xffff,
    IUP_LEFT: 0xfffe,
    IUP_RIGHT: 0xfffd,
    IUP_MOUSEPOS: 0xfffc,
    IUP_CURRENT: 0xfffb,
    IUP_CENTERPARENT: 0xfffa,
});

// Must match GuiCallbackKind in shim/gui_shim.h.
const CB_KIND = Object.freeze({
    VOID: 0,
    CLOSE: 1,
    INT: 2,
    INT2: 3,
    LIST_ACTION: 4,
    INT_STR: 5,
    STR: 6,
    INT2_STR: 7,
    INT3: 8,
    PTR_INT2: 9,
    BUTTON: 10,
    MOTION: 11,
    WHEEL: 12,
    SCROLL: 13,
});

// Modifier/button bitmask packed by gui_pack_status() in shim/gui_shim.c.
const MOD_MASK = Object.freeze({
    SHIFT: 1 << 0,
    CTRL: 1 << 1,
    ALT: 1 << 2,
    META: 1 << 3,
    DOUBLE: 1 << 4,
    BTN1: 1 << 5,
    BTN2: 1 << 6,
    BTN3: 1 << 7,
    PRECISE: 1 << 8,
});

function defaultLibFilename() {
    if (process.platform === "darwin") return "libonde_gui.dylib";
    if (process.platform === "win32") return "onde_gui.dll";
    return "libonde_gui.so";
}

function resolveLibPath() {
    if (process.env.ONDE_GUI_LIB) {
        return path.resolve(process.env.ONDE_GUI_LIB);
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
    return path.resolve(__dirname, defaultLibFilename());
}

const SYMBOLS = {
    // --- Portable shim (gui_shim.h) ---
    gui_open: { args: [], ret: ffi.i32 },
    gui_close: { args: [], ret: ffi.voidType },
    gui_dispatch: { args: [IH], ret: ffi.voidType },
    gui_on: { args: [IH, ffi.cstring, ffi.i32, ffi.i32], ret: ffi.i32 },
    gui_off: { args: [IH, ffi.cstring], ret: ffi.voidType },
    gui_forget: { args: [IH], ret: ffi.voidType },
    gui_wait_until: { args: [ffi.i32, ffi.isize, ffi.isize], ret: ffi.i32 },
    gui_drain: { args: [ffi.i32], ret: ffi.i32 },
    gui_queue_count: { args: [], ret: ffi.i32 },
    gui_latency: { args: [], ret: ffi.cstring },
    gui_latency_reset: { args: [], ret: ffi.voidType },
    gui_wait_count: { args: [], ret: ffi.i64 },
    gui_wait_reset: { args: [], ret: ffi.voidType },
    gui_signal_writes: { args: [], ret: ffi.i64 },
    gui_draw_linear_gradient_stops: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, ffi.f64, ffi.cstring, IH, ffi.i32],
        ret: ffi.voidType,
    },
    gui_draw_radial_gradient_stops: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.cstring, IH, ffi.i32],
        ret: ffi.voidType,
    },
    gui_draw_rgba: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, IH, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },
    gui_draw_rgba_premultiplied: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, IH, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },

    // --- Safe IUP 4.1.0 core ---
    IupVersion: { args: [], ret: ffi.cstring },
    iupdrvGetDevicePixelRatio: { args: [], ret: ffi.f64 },
    // Deliberately omitted: IupSetAttribute, IupSetGlobal, IupMainLoop, IupLoopStepWait.
    IupStoreGlobal: { args: [ffi.cstring, ffi.cstring], ret: ffi.voidType },
    IupGetGlobal: { args: [ffi.cstring], ret: ffi.cstring },
    IupSetHandle: { args: [ffi.cstring, IH], ret: IH },
    IupStoreAttribute: { args: [IH, ffi.cstring, ffi.cstring], ret: ffi.voidType },
    IupGetAttribute: { args: [IH, ffi.cstring], ret: ffi.cstring },
    IupSetStrAttributeId: { args: [IH, ffi.cstring, ffi.i32, ffi.cstring], ret: ffi.voidType },
    IupGetAttributeId: { args: [IH, ffi.cstring, ffi.i32], ret: ffi.cstring },
    IupSetStrAttributeId2: {
        args: [IH, ffi.cstring, ffi.i32, ffi.i32, ffi.cstring],
        ret: ffi.voidType,
    },
    IupGetAttributeId2: { args: [IH, ffi.cstring, ffi.i32, ffi.i32], ret: ffi.cstring },
    IupSetAttributeHandle: { args: [IH, ffi.cstring, IH], ret: ffi.voidType },
    IupGetAttributeHandle: { args: [IH, ffi.cstring], ret: IH },

    // Hierarchy & display
    IupShow: { args: [IH], ret: ffi.i32 },
    IupShowXY: { args: [IH, ffi.i32, ffi.i32], ret: ffi.i32 },
    IupPopup: { args: [IH, ffi.i32, ffi.i32], ret: ffi.i32 },
    IupHide: { args: [IH], ret: ffi.i32 },
    IupMap: { args: [IH], ret: ffi.i32 },
    IupUnmap: { args: [IH], ret: ffi.voidType },
    IupDestroy: { args: [IH], ret: ffi.voidType },
    IupAppend: { args: [IH, IH], ret: IH },
    IupInsert: { args: [IH, IH, IH], ret: IH },
    IupDetach: { args: [IH], ret: ffi.voidType },
    IupRefresh: { args: [IH], ret: ffi.voidType },
    IupRefreshChildren: { args: [IH], ret: ffi.voidType },
    IupGetChild: { args: [IH, ffi.i32], ret: IH },
    IupGetChildCount: { args: [IH], ret: ffi.i32 },
    IupGetParent: { args: [IH], ret: IH },
    IupGetDialog: { args: [IH], ret: IH },
    IupSetFocus: { args: [IH], ret: IH },
    IupGetFocus: { args: [], ret: IH },

    // Containers & layout (created empty via fn(NULL) + IupAppend to avoid varargs FFI shape limits)
    IupDialog: { args: [IH], ret: IH },
    IupVbox: { args: [IH], ret: IH },
    IupHbox: { args: [IH], ret: IH },
    IupGridBox: { args: [IH], ret: IH },
    IupZbox: { args: [IH], ret: IH },
    IupMultiBox: { args: [IH], ret: IH },
    IupCbox: { args: [IH], ret: IH },
    IupRadio: { args: [IH], ret: IH },
    IupFrame: { args: [IH], ret: IH },
    IupScrollBox: { args: [IH], ret: IH },
    IupExpander: { args: [IH], ret: IH },
    IupSbox: { args: [IH], ret: IH },
    IupBackgroundBox: { args: [IH], ret: IH },
    IupDetachBox: { args: [IH], ret: IH },
    IupPopover: { args: [IH], ret: IH },
    IupTabs: { args: [IH], ret: IH },
    IupSplit: { args: [IH, IH], ret: IH },
    IupFill: { args: [], ret: IH },
    IupSpace: { args: [], ret: IH },

    // Controls
    IupLabel: { args: [ffi.cstring], ret: IH },
    IupButton: { args: [ffi.cstring], ret: IH },
    IupText: { args: [], ret: IH },
    IupToggle: { args: [ffi.cstring], ret: IH },
    IupList: { args: [], ret: IH },
    IupProgressBar: { args: [], ret: IH },
    IupVal: { args: [ffi.cstring], ret: IH },
    IupSeparator: { args: [], ret: IH },
    IupLink: { args: [ffi.cstring, ffi.cstring], ret: IH },
    IupDatePick: { args: [], ret: IH },
    IupCalendar: { args: [], ret: IH },
    IupTree: { args: [], ret: IH },
    IupTable: { args: [], ret: IH },
    IupDial: { args: [ffi.cstring], ret: IH },
    IupColorbar: { args: [], ret: IH },
    IupColorBrowser: { args: [], ret: IH },
    IupCanvas: { args: [], ret: IH },
    IupImageRGBA: { args: [ffi.i32, ffi.i32, IH], ret: IH },

    // 2D Draw API (iupdraw.h)
    IupDrawBegin: { args: [IH], ret: ffi.voidType },
    IupDrawEnd: { args: [IH], ret: ffi.voidType },
    IupDrawSave: { args: [IH], ret: ffi.voidType },
    IupDrawRestore: { args: [IH], ret: ffi.voidType },
    IupDrawSaveLayer: { args: [IH, ffi.i32], ret: ffi.voidType },
    IupDrawTranslate: { args: [IH, ffi.f64, ffi.f64], ret: ffi.voidType },
    IupDrawScale: { args: [IH, ffi.f64, ffi.f64], ret: ffi.voidType },
    IupDrawRotate: { args: [IH, ffi.f64], ret: ffi.voidType },
    IupDrawResetTransform: { args: [IH], ret: ffi.voidType },
    IupDrawSetClipRect: { args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawSetClipRoundedRect: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },
    IupDrawResetClip: { args: [IH], ret: ffi.voidType },
    IupDrawParentBackground: { args: [IH], ret: ffi.voidType },
    IupDrawLine: { args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawRectangle: { args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawRoundedRectangle: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },
    IupDrawArc: {
        args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32, ffi.f64, ffi.f64],
        ret: ffi.voidType,
    },
    IupDrawEllipse: { args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawPixel: { args: [IH, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawPathCreate: { args: [], ret: IH },
    IupDrawPathClear: { args: [IH], ret: ffi.voidType },
    IupDrawSetPath: { args: [IH, IH], ret: ffi.voidType },
    IupDrawPathGetBounds: { args: [IH, IH, IH, IH, IH], ret: ffi.voidType },
    IupDrawPathContains: { args: [IH, ffi.i32, ffi.i32, ffi.i32], ret: ffi.i32 },
    IupDrawPathSetSvg: { args: [IH, ffi.cstring], ret: ffi.i32 },
    IupDrawPathFill: { args: [IH, ffi.i32], ret: ffi.voidType },
    IupDrawPathStroke: { args: [IH], ret: ffi.voidType },
    IupDrawText: {
        args: [IH, ffi.cstring, ffi.i32, ffi.i32, ffi.i32, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },
    IupDrawImage: {
        args: [IH, ffi.cstring, ffi.i32, ffi.i32, ffi.i32, ffi.i32],
        ret: ffi.voidType,
    },
    IupDrawFocusRect: { args: [IH, ffi.i32, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    IupDrawGetSize: { args: [IH, IH, IH], ret: ffi.voidType },
    IupDrawGetTextSize: { args: [IH, ffi.cstring, ffi.i32, IH, IH], ret: ffi.voidType },
    IupDrawGetTextMetrics: { args: [IH, IH, IH, IH], ret: ffi.voidType },

    // Menus & predefined dialogs
    IupMenu: { args: [IH], ret: IH },
    IupSubmenu: { args: [ffi.cstring, IH], ret: IH },
    IupMenuItem: { args: [ffi.cstring], ret: IH },
    IupMenuSeparator: { args: [], ret: IH },
    IupFileDlg: { args: [], ret: IH },
    IupMessageDlg: { args: [], ret: IH },
    IupColorDlg: { args: [], ret: IH },
    IupFontDlg: { args: [], ret: IH },
    IupProgressDlg: { args: [], ret: IH },

    // System & non-visual
    IupTimer: { args: [], ret: IH },
    IupClipboard: { args: [], ret: IH },
    IupTray: { args: [], ret: IH },
    IupNotify: { args: [], ret: IH },
};

const libPath = resolveLibPath();
const lib = ffi.dlopen(libPath, SYMBOLS);

module.exports = {
    PLUGIN_ID,
    IH,
    CB_KIND,
    MOD_MASK,
    constants,
    libPath,
    lib,
    symbols: lib.symbols,
};
