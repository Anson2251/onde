"use strict";

// @onde/litehtml — an HTML-only native renderer plugin.
//
// This module accepts HTML and returns straight-alpha RGBA frames. Markdown,
// remark, document themes and HTML sanitation are application concerns and are
// deliberately not part of this package.

const ffi = require("onde:ffi");
const { symbols, libPath } = require("./lib/binding");
const { renderPngNative } = require("./lib/png");

const NULL_ADDRESS = 0n;

function nativeError(handle, fallback) {
    let message = "";
    try {
        message = symbols.onde_lh_error(handle) || "";
    } catch {
        message = "";
    }
    return message || fallback;
}

function assertFiniteNumber(name, value) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new TypeError(`${name} must be a finite number`);
    }
    return value;
}

function assertPositive(name, value) {
    assertFiniteNumber(name, value);
    if (!(value > 0)) {
        throw new RangeError(`${name} must be greater than 0`);
    }
    return value;
}

const MouseModifier = Object.freeze({
    None: 0,
    Shift: 1,
    Ctrl: 2,
});

function assertModifiers(value) {
    if (value === undefined) return 0;
    if (!Number.isInteger(value) || value < 0 || value > 3) {
        throw new TypeError("mouse modifiers must be an integer from 0 to 3");
    }
    return value;
}

class NativeDocument {
    constructor(html, options) {
        if (typeof html !== "string") {
            throw new TypeError("createDocument(html) expects an HTML string");
        }
        options = options === undefined || options === null ? {} : options;
        if (typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("createDocument options must be an object");
        }
        if (options.baseUrl !== undefined && options.baseUrl !== null) {
            if (typeof options.baseUrl !== "string") {
                throw new TypeError("options.baseUrl must be a string");
            }
        }

        this._handle = null;
        this._disposed = false;
        this._baseUrl = options.baseUrl || "";

        const handle = symbols.onde_lh_create();
        if (!handle || handle.address === NULL_ADDRESS) {
            throw new Error("@onde/litehtml could not create a native document");
        }
        this._handle = handle;

        if (symbols.onde_lh_set_html(handle, html, this._baseUrl) === 0) {
            const message = nativeError(handle, "could not set HTML");
            symbols.onde_lh_destroy(handle);
            this._handle = null;
            this._disposed = true;
            throw new Error(`@onde/litehtml: ${message}`);
        }
    }

    get disposed() {
        return this._disposed;
    }

    _requireHandle() {
        if (this._disposed || !this._handle) {
            throw new Error("this @onde/litehtml document has been disposed");
        }
        return this._handle;
    }

    setHtml(html) {
        const handle = this._requireHandle();
        if (typeof html !== "string") {
            throw new TypeError("setHtml(html) expects an HTML string");
        }
        if (symbols.onde_lh_set_html(handle, html, this._baseUrl) === 0) {
            throw new Error(`@onde/litehtml: ${nativeError(handle, "could not set HTML")}`);
        }
    }

    render(options) {
        const handle = this._requireHandle();
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("render(options) expects an object");
        }
        const width = assertPositive("render width", options.width);
        const height = assertPositive("render height", options.height);
        const scale =
            options.scale === undefined ? 1 : assertPositive("render scale", options.scale);
        if (scale > 4) {
            throw new RangeError("render scale must be at most 4");
        }
        const scrollTop =
            options.scrollTop === undefined
                ? 0
                : assertFiniteNumber("render scrollTop", options.scrollTop);
        if (options.premultiplied !== undefined && typeof options.premultiplied !== "boolean") {
            throw new TypeError("render premultiplied must be a boolean");
        }
        const premultiplied = Boolean(options.premultiplied);
        const ok = premultiplied
            ? symbols.onde_lh_render_premultiplied(handle, width, height, scrollTop, scale)
            : symbols.onde_lh_render(handle, width, height, scrollTop, scale);

        if (ok === 0) {
            throw new Error(`@onde/litehtml: ${nativeError(handle, "render failed")}`);
        }

        const pixelWidth = Number(symbols.onde_lh_pixel_width(handle));
        const pixelHeight = Number(symbols.onde_lh_pixel_height(handle));
        const pixelsPtr = symbols.onde_lh_pixels(handle);
        if (
            !pixelsPtr ||
            pixelsPtr.address === NULL_ADDRESS ||
            pixelWidth <= 0 ||
            pixelHeight <= 0
        ) {
            throw new Error("@onde/litehtml: renderer returned an empty frame");
        }
        const byteLength = pixelWidth * pixelHeight * 4;
        const buffer = ffi.toArrayBuffer(pixelsPtr, 0, byteLength);

        return {
            width,
            height,
            pixelWidth,
            pixelHeight,
            contentWidth: Number(symbols.onde_lh_content_width(handle)),
            contentHeight: Number(symbols.onde_lh_content_height(handle)),
            scrollTop: Number(symbols.onde_lh_scroll_top(handle)),
            premultiplied,
            pixels: new Uint8Array(buffer),
        };
    }

    renderPng(options) {
        const handle = this._requireHandle();
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("renderPng(options) expects an object");
        }
        const width = assertPositive("render width", options.width);
        const scale =
            options.scale === undefined ? 1 : assertPositive("render scale", options.scale);
        if (scale > 4) {
            throw new RangeError("render scale must be at most 4");
        }
        const scrollTop =
            options.scrollTop === undefined
                ? 0
                : assertFiniteNumber("render scrollTop", options.scrollTop);
        if (options.fullPage !== undefined && typeof options.fullPage !== "boolean") {
            throw new TypeError("render fullPage must be a boolean");
        }

        const wantsFullPage =
            options.fullPage === true ||
            (options.fullPage === undefined && options.height === undefined);
        let height;
        if (wantsFullPage) {
            height =
                options.height === undefined ? 1 : assertPositive("render height", options.height);
        } else {
            if (options.height === undefined) {
                throw new TypeError("renderPng height is required unless fullPage is true");
            }
            height = assertPositive("render height", options.height);
        }
        return renderPngNative(
            handle,
            width,
            height,
            wantsFullPage ? 0 : scrollTop,
            scale,
            wantsFullPage,
        );
    }

    click(x, y) {
        const handle = this._requireHandle();
        assertFiniteNumber("click x", x);
        assertFiniteNumber("click y", y);
        const url = symbols.onde_lh_click(handle, x, y);
        return url === undefined || url === null || url === "" ? null : String(url);
    }

    mouseDown(x, y, modifiers) {
        const handle = this._requireHandle();
        assertFiniteNumber("mouseDown x", x);
        assertFiniteNumber("mouseDown y", y);
        return Boolean(symbols.onde_lh_mouse_down(handle, x, y, assertModifiers(modifiers)));
    }

    mouseUp(x, y, modifiers) {
        const handle = this._requireHandle();
        assertFiniteNumber("mouseUp x", x);
        assertFiniteNumber("mouseUp y", y);
        const url = symbols.onde_lh_mouse_up(handle, x, y, assertModifiers(modifiers));
        return url === undefined || url === null || url === "" ? null : String(url);
    }

    doubleClick(x, y, modifiers) {
        const handle = this._requireHandle();
        assertFiniteNumber("doubleClick x", x);
        assertFiniteNumber("doubleClick y", y);
        return Boolean(symbols.onde_lh_double_click(handle, x, y, assertModifiers(modifiers)));
    }

    selectLine(x, y) {
        const handle = this._requireHandle();
        assertFiniteNumber("selectLine x", x);
        assertFiniteNumber("selectLine y", y);
        return Boolean(symbols.onde_lh_select_line(handle, x, y));
    }

    selectAll() {
        return Boolean(symbols.onde_lh_select_all(this._requireHandle()));
    }

    clearSelection() {
        return Boolean(symbols.onde_lh_clear_selection(this._requireHandle()));
    }

    selectionText() {
        const text = symbols.onde_lh_selection_text(this._requireHandle());
        return text === undefined || text === null ? "" : String(text);
    }

    hover(x, y) {
        const handle = this._requireHandle();
        assertFiniteNumber("hover x", x);
        assertFiniteNumber("hover y", y);
        const cursor = symbols.onde_lh_hover(handle, x, y);
        return cursor === undefined || cursor === null ? "" : String(cursor);
    }

    dispose() {
        if (this._disposed) {
            return;
        }
        const handle = this._handle;
        this._handle = null;
        this._disposed = true;
        if (handle && handle.address !== NULL_ADDRESS) {
            symbols.onde_lh_destroy(handle);
        }
    }

    [Symbol.dispose]() {
        this.dispose();
    }
}

function createDocument(html, options) {
    return new NativeDocument(html, options);
}

function renderToPng(html, options) {
    if (typeof html !== "string") {
        throw new TypeError("renderToPng(html, options) expects an HTML string");
    }
    const opts = options === undefined ? {} : options;
    if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
        throw new TypeError("renderToPng options must be an object");
    }
    const doc = createDocument(html, { baseUrl: opts.baseUrl });
    try {
        return doc.renderPng(opts);
    } finally {
        doc.dispose();
    }
}

module.exports = {
    createDocument,
    renderToPng,
    MouseModifier,
    libPath,
};
