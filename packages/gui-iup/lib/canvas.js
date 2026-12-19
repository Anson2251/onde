"use strict";

// Low-level 2D vector & pixel drawing canvas (`gui.canvas`) over IupCanvas + IupDraw* (ADR-0018).
//
// Preserves ADR-0017's zero-re-entrancy invariant: paint passes run strictly inside JS
// macrotask/microtask turns using IUP's offscreen HiDPI backing buffer (`IupDrawBegin`/`End`),
// and `canvas.redraw()` coalesces multiple requests via `queueMicrotask`.

const ffi = require("onde:ffi");
const { symbols } = require("./binding");
const { open, attachEvent, addTeardownHook } = require("./events");
const { parseColor, formatIupColor, mapCursor, unmapCursor } = require("./css");
const { wrapElement, applyCommonOptions } = require("./widgets");

// Reusable 1-element Int32 scratch buffers for IupDrawGet* out-parameters.
const SCRATCH_A = new Int32Array(1);
const SCRATCH_B = new Int32Array(1);
const SCRATCH_C = new Int32Array(1);
const PTR_A = ffi.ptr(SCRATCH_A);
const PTR_B = ffi.ptr(SCRATCH_B);
const PTR_C = ffi.ptr(SCRATCH_C);

// Bounded LRU cache for parsed SVG path handles (`IupDrawPathCreate` + `IupDrawPathSetSvg`).
const SVG_CACHE_MAX = 256;
const svgPathCache = new Map(); // d -> Ihandle*

function getCachedSvgPath(d) {
    if (typeof d !== "string" || !d) return null;
    if (svgPathCache.has(d)) {
        const hit = svgPathCache.get(d);
        // Refresh LRU position
        svgPathCache.delete(d);
        svgPathCache.set(d, hit);
        return hit;
    }
    const handle = symbols.IupDrawPathCreate();
    if (!handle) return null;
    const ok = symbols.IupDrawPathSetSvg(handle, d);
    if (!ok) {
        symbols.IupDestroy(handle);
        return null;
    }
    if (svgPathCache.size >= SVG_CACHE_MAX) {
        const oldestKey = svgPathCache.keys().next().value;
        const oldestHandle = svgPathCache.get(oldestKey);
        svgPathCache.delete(oldestKey);
        if (oldestHandle) symbols.IupDestroy(oldestHandle);
    }
    svgPathCache.set(d, handle);
    return handle;
}

function clearSvgPathCache() {
    for (const handle of svgPathCache.values()) {
        if (handle) {
            try {
                symbols.IupDestroy(handle);
            } catch {
                // Ignore during teardown.
            }
        }
    }
    svgPathCache.clear();
}

function toIupColorString(input) {
    if (!input) return "0 0 0";
    if (typeof input === "object" && typeof input.r === "number") {
        return formatIupColor(input);
    }
    const parsed = parseColor(input);
    return parsed ? formatIupColor(parsed) : String(input);
}

function mapLineStyle(style) {
    if (style === "dashed") return "STROKE_DASH";
    if (style === "dotted") return "STROKE_DOT";
    return "STROKE";
}

function queryCanvasSize(handle) {
    SCRATCH_A[0] = 0;
    SCRATCH_B[0] = 0;
    symbols.IupDrawGetSize(handle, PTR_A, PTR_B);
    return { width: SCRATCH_A[0], height: SCRATCH_B[0] };
}

function measureTextOnHandle(handle, text, font) {
    if (!text) return { width: 0, height: 0 };
    if (font) symbols.IupStoreAttribute(handle, "DRAWFONT", font);
    SCRATCH_A[0] = 0;
    SCRATCH_B[0] = 0;
    symbols.IupDrawGetTextSize(handle, String(text), -1, PTR_A, PTR_B);
    return { width: SCRATCH_A[0], height: SCRATCH_B[0] };
}

class DrawContext {
    constructor(handle, width, height) {
        this._handle = handle;
        this.width = width;
        this.height = height;
        this.fillStyle = "#000000";
        this.strokeStyle = "#000000";
        this.lineWidth = 1;
        this.lineStyle = "solid";
        this.font = null;
        this.textAlign = "left";
    }

    _applyFill() {
        symbols.IupStoreAttribute(this._handle, "DRAWCOLOR", toIupColorString(this.fillStyle));
        symbols.IupStoreAttribute(this._handle, "DRAWSTYLE", "FILL");
    }

    _applyStroke() {
        symbols.IupStoreAttribute(this._handle, "DRAWCOLOR", toIupColorString(this.strokeStyle));
        symbols.IupStoreAttribute(this._handle, "DRAWSTYLE", mapLineStyle(this.lineStyle));
        symbols.IupStoreAttribute(this._handle, "DRAWLINEWIDTH", String(Math.max(1, Math.round(this.lineWidth))));
    }

    clearParent() {
        symbols.IupDrawParentBackground(this._handle);
    }

    clear(color) {
        const prev = this.fillStyle;
        this.fillStyle = color;
        this.fillRect(0, 0, this.width, this.height);
        this.fillStyle = prev;
    }

    save() {
        symbols.IupDrawSave(this._handle);
    }

    restore() {
        symbols.IupDrawRestore(this._handle);
    }

    saveLayer(opacity) {
        const alpha = Math.max(0, Math.min(255, Math.round(Number(opacity) * 255)));
        symbols.IupDrawSaveLayer(this._handle, alpha);
    }

    translate(tx, ty) {
        symbols.IupDrawTranslate(this._handle, Number(tx) || 0, Number(ty) || 0);
    }

    scale(sx, sy) {
        const x = sx === null || sx === undefined || sx === "" ? 1 : Number(sx);
        const y = sy === null || sy === undefined || sy === "" ? 1 : Number(sy);
        symbols.IupDrawScale(
            this._handle,
            Number.isFinite(x) ? x : 1,
            Number.isFinite(y) ? y : 1,
        );
    }

    rotate(deg) {
        symbols.IupDrawRotate(this._handle, Number(deg) || 0);
    }

    resetTransform() {
        symbols.IupDrawResetTransform(this._handle);
    }

    clipRect(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        const x1 = Math.round(x);
        const y1 = Math.round(y);
        const x2 = Math.round(x + w - 1);
        const y2 = Math.round(y + h - 1);
        symbols.IupDrawSetClipRect(this._handle, x1, y1, x2, y2);
    }

    clipRoundRect(x, y, w, h, r) {
        if (w <= 0 || h <= 0) return;
        const x1 = Math.round(x);
        const y1 = Math.round(y);
        const x2 = Math.round(x + w - 1);
        const y2 = Math.round(y + h - 1);
        const radius = Math.max(0, Math.round(Math.min(r, w / 2, h / 2)));
        if (radius <= 0) {
            symbols.IupDrawSetClipRect(this._handle, x1, y1, x2, y2);
        } else {
            symbols.IupDrawSetClipRoundedRect(this._handle, x1, y1, x2, y2, radius);
        }
    }

    resetClip() {
        symbols.IupDrawResetClip(this._handle);
    }

    line(x1, y1, x2, y2) {
        this._applyStroke();
        symbols.IupDrawLine(
            this._handle,
            Math.round(x1),
            Math.round(y1),
            Math.round(x2),
            Math.round(y2),
        );
    }

    fillRect(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        this._applyFill();
        symbols.IupDrawRectangle(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
        );
    }

    strokeRect(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        this._applyStroke();
        symbols.IupDrawRectangle(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
        );
    }

    fillRoundRect(x, y, w, h, r) {
        if (w <= 0 || h <= 0) return;
        const radius = Math.max(0, Math.round(Math.min(r, w / 2, h / 2)));
        if (radius <= 0) {
            this.fillRect(x, y, w, h);
            return;
        }
        this._applyFill();
        symbols.IupDrawRoundedRectangle(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
            radius,
        );
    }

    strokeRoundRect(x, y, w, h, r) {
        if (w <= 0 || h <= 0) return;
        const radius = Math.max(0, Math.round(Math.min(r, w / 2, h / 2)));
        if (radius <= 0) {
            this.strokeRect(x, y, w, h);
            return;
        }
        this._applyStroke();
        symbols.IupDrawRoundedRectangle(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
            radius,
        );
    }

    fillEllipse(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        this._applyFill();
        symbols.IupDrawEllipse(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
        );
    }

    strokeEllipse(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        this._applyStroke();
        symbols.IupDrawEllipse(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
        );
    }

    arc(x, y, w, h, startDeg, endDeg, fill = false) {
        if (w <= 0 || h <= 0) return;
        if (fill) this._applyFill();
        else this._applyStroke();
        symbols.IupDrawArc(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
            Number(startDeg) || 0,
            Number(endDeg) || 0,
        );
    }

    linearGradient(x, y, w, h, cssAngleDeg, stops) {
        if (w <= 0 || h <= 0 || !Array.isArray(stops) || stops.length < 2) return;
        const count = Math.min(32, stops.length);
        const colors = [];
        const offsets = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            colors.push(toIupColorString(stops[i].color));
            offsets[i] = Number(stops[i].offset) || 0;
        }
        // CSS 0deg = up, 90deg = right, 180deg = down; IUP angle = 90 - cssAngle.
        const deg =
            cssAngleDeg === null || cssAngleDeg === undefined || cssAngleDeg === ""
                ? 180
                : Number(cssAngleDeg);
        const iupAngle = 90 - (Number.isFinite(deg) ? deg : 180);
        symbols.gui_draw_linear_gradient_stops(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
            iupAngle,
            colors.join("\n"),
            ffi.ptr(offsets),
            count,
        );
    }

    radialGradient(cx, cy, radius, stops) {
        if (radius <= 0 || !Array.isArray(stops) || stops.length < 2) return;
        const count = Math.min(32, stops.length);
        const colors = [];
        const offsets = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            colors.push(toIupColorString(stops[i].color));
            offsets[i] = Number(stops[i].offset) || 0;
        }
        symbols.gui_draw_radial_gradient_stops(
            this._handle,
            Math.round(cx),
            Math.round(cy),
            Math.round(radius),
            colors.join("\n"),
            ffi.ptr(offsets),
            count,
        );
    }

    _drawSvgPath(d, opts, mode) {
        const pathHandle = getCachedSvgPath(d);
        if (!pathHandle) return;
        const o = opts || {};
        const viewBox = Number(o.viewBox) || 24;
        const targetW = Number(o.width || o.size || viewBox);
        const targetH = Number(o.height || o.size || viewBox);
        const x = Number(o.x) || 0;
        const y = Number(o.y) || 0;

        this.save();
        if (x !== 0 || y !== 0) this.translate(x, y);
        if (targetW !== viewBox || targetH !== viewBox) {
            this.scale(targetW / viewBox, targetH / viewBox);
        }
        symbols.IupDrawSetPath(this._handle, pathHandle);
        if (mode === "fill") {
            this._applyFill();
            const rule = o.rule === "evenodd" ? 1 : 0;
            symbols.IupDrawPathFill(this._handle, rule);
        } else {
            this._applyStroke();
            symbols.IupDrawPathStroke(this._handle);
        }
        symbols.IupDrawSetPath(this._handle, null);
        this.restore();
    }

    fillSvgPath(d, opts) {
        this._drawSvgPath(d, opts, "fill");
    }

    strokeSvgPath(d, opts) {
        this._drawSvgPath(d, opts, "stroke");
    }

    fillText(text, x, y, w = -1, h = -1) {
        if (text === null || text === undefined || text === "") return;
        const str = String(text);
        symbols.IupStoreAttribute(this._handle, "DRAWCOLOR", toIupColorString(this.fillStyle));
        if (this.font) symbols.IupStoreAttribute(this._handle, "DRAWFONT", this.font);
        const align =
            this.textAlign === "center"
                ? "ACENTER"
                : this.textAlign === "right"
                  ? "ARIGHT"
                  : "ALEFT";
        symbols.IupStoreAttribute(this._handle, "DRAWTEXTALIGNMENT", align);
        symbols.IupDrawText(
            this._handle,
            str,
            -1,
            Math.round(x),
            Math.round(y),
            w >= 0 ? Math.round(w) : -1,
            h >= 0 ? Math.round(h) : -1,
        );
    }

    measureText(text, font) {
        return measureTextOnHandle(this._handle, text, font || this.font);
    }

    textMetrics(font) {
        if (font || this.font) {
            symbols.IupStoreAttribute(this._handle, "DRAWFONT", font || this.font);
        }
        SCRATCH_A[0] = 0;
        SCRATCH_B[0] = 0;
        SCRATCH_C[0] = 0;
        symbols.IupDrawGetTextMetrics(this._handle, PTR_A, PTR_B, PTR_C);
        return { ascent: SCRATCH_A[0], descent: SCRATCH_B[0], lineHeight: SCRATCH_C[0] };
    }

    focusRect(x, y, w, h) {
        if (w <= 0 || h <= 0) return;
        symbols.IupDrawFocusRect(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(x + w - 1),
            Math.round(y + h - 1),
        );
    }

    blitRGBA(pixels, x, y, w, h, imgW = w, imgH = h, options) {
        if (!(pixels instanceof Uint8Array)) {
            throw new TypeError("blitRGBA(pixels, ...) requires a Uint8Array");
        }
        const iw = Math.round(imgW);
        const ih = Math.round(imgH);
        if (iw <= 0 || ih <= 0 || w <= 0 || h <= 0) return;
        if (pixels.byteLength < iw * ih * 4) {
            throw new RangeError(
                `blitRGBA buffer too small: need at least ${iw * ih * 4} bytes, got ${pixels.byteLength}`,
            );
        }
        const premultiplied = Boolean(options && options.premultiplied);
        const drawFn = premultiplied ? symbols.gui_draw_rgba_premultiplied : symbols.gui_draw_rgba;
        drawFn(
            this._handle,
            Math.round(x),
            Math.round(y),
            Math.round(w),
            Math.round(h),
            ffi.ptr(pixels),
            iw,
            ih,
        );
    }
}

function canvas(options, kind = "canvas") {
    open();
    const opts = options || {};
    const handle = symbols.IupCanvas();
    const el = wrapElement(handle, kind);

    // Default clean canvas attributes (no native border unless requested).
    symbols.IupStoreAttribute(handle, "BORDER", opts.border ? "YES" : "NO");
    symbols.IupStoreAttribute(handle, "EXPAND", "NO");
    symbols.IupStoreAttribute(handle, "CANFOCUS", opts.canFocus ? "YES" : "NO");
    if (opts.transparent) {
        symbols.IupStoreAttribute(handle, "_ONDE_TRANSPARENT", "YES");
    }
    if (opts.cursor !== undefined) {
        symbols.IupStoreAttribute(handle, "CURSOR", mapCursor(opts.cursor));
    }

    applyCommonOptions(el, opts);

    let drawHandler = typeof opts.onDraw === "function" ? opts.onDraw : null;
    let beforePaintHook = typeof opts._beforePaint === "function" ? opts._beforePaint : null;
    let pointerDownHandler = typeof opts.onPointerDown === "function" ? opts.onPointerDown : null;
    let pointerUpHandler = typeof opts.onPointerUp === "function" ? opts.onPointerUp : null;
    let buttonHandler = typeof opts.onButton === "function" ? opts.onButton : null;
    let dirty = false;

    function paintNow() {
        dirty = false;
        if (el.destroyed || !drawHandler) return;
        if (beforePaintHook) {
            beforePaintHook();
            if (el.destroyed) return;
        }
        symbols.IupDrawBegin(handle);
        try {
            const { width, height } = queryCanvasSize(handle);
            if (width <= 0 || height <= 0) return;
            const ctx = new DrawContext(handle, width, height);
            drawHandler(ctx, { target: el, width, height });
        } finally {
            symbols.IupDrawEnd(handle);
        }
    }

    function redraw() {
        if (el.destroyed || dirty) return;
        dirty = true;
        queueMicrotask(() => {
            if (dirty && !el.destroyed) paintNow();
        });
    }

    function syncButtonSubscription() {
        if (pointerDownHandler || pointerUpHandler || buttonHandler) {
            attachEvent(el, "button", (ev) => {
                if (buttonHandler) buttonHandler(ev);
                if (ev.pressed && pointerDownHandler) pointerDownHandler(ev);
                if (!ev.pressed && pointerUpHandler) pointerUpHandler(ev);
            });
        } else {
            attachEvent(el, "button", null);
        }
    }

    attachEvent(el, "draw", () => {
        paintNow();
    });

    if (opts.onResize !== undefined) attachEvent(el, "resize", opts.onResize);
    if (opts.onPointerMove !== undefined) attachEvent(el, "pointermove", opts.onPointerMove);
    if (opts.onPointerEnter !== undefined) attachEvent(el, "pointerenter", opts.onPointerEnter);
    if (opts.onPointerLeave !== undefined) attachEvent(el, "pointerleave", opts.onPointerLeave);
    if (opts.onWheel !== undefined) attachEvent(el, "wheel", opts.onWheel);
    if (opts.onFocus !== undefined) attachEvent(el, "focus", opts.onFocus);
    if (opts.onBlur !== undefined) attachEvent(el, "blur", opts.onBlur);
    if (opts.onMap !== undefined) attachEvent(el, "map", opts.onMap);
    syncButtonSubscription();

    // Attach canvas-specific methods & reactive properties directly on the underlying Element instance.
    Object.defineProperties(el._raw, {
        redraw: { value: redraw, enumerable: false, configurable: true },
        paintNow: { value: paintNow, enumerable: false, configurable: true },
        _setBeforePaint: {
            value: (fn) => {
                beforePaintHook = typeof fn === "function" ? fn : null;
            },
            enumerable: false,
            configurable: true,
        },
        measureText: {
            value: (text, font) => measureTextOnHandle(handle, text, font),
            enumerable: false,
            configurable: true,
        },
        onDraw: {
            get: () => drawHandler,
            set: (fn) => {
                drawHandler = typeof fn === "function" ? fn : null;
                redraw();
            },
            enumerable: true,
            configurable: true,
        },
        onPointerDown: {
            get: () => pointerDownHandler,
            set: (fn) => {
                pointerDownHandler = typeof fn === "function" ? fn : null;
                syncButtonSubscription();
            },
            enumerable: true,
            configurable: true,
        },
        onPointerUp: {
            get: () => pointerUpHandler,
            set: (fn) => {
                pointerUpHandler = typeof fn === "function" ? fn : null;
                syncButtonSubscription();
            },
            enumerable: true,
            configurable: true,
        },
        onButton: {
            get: () => buttonHandler,
            set: (fn) => {
                buttonHandler = typeof fn === "function" ? fn : null;
                syncButtonSubscription();
            },
            enumerable: true,
            configurable: true,
        },
        canFocus: {
            get: () => symbols.IupGetAttribute(handle, "CANFOCUS") === "YES",
            set: (val) => {
                symbols.IupStoreAttribute(handle, "CANFOCUS", val ? "YES" : "NO");
            },
            enumerable: true,
            configurable: true,
        },
        transparent: {
            get: () => symbols.IupGetAttribute(handle, "_ONDE_TRANSPARENT") === "YES",
            set: (val) => {
                symbols.IupStoreAttribute(handle, "_ONDE_TRANSPARENT", val ? "YES" : null);
                redraw();
            },
            enumerable: true,
            configurable: true,
        },
        cursor: {
            get: () => unmapCursor(symbols.IupGetAttribute(handle, "CURSOR")),
            set: (val) => {
                symbols.IupStoreAttribute(handle, "CURSOR", mapCursor(val));
            },
            enumerable: true,
            configurable: true,
        },
    });

    return el;
}

addTeardownHook(() => {
    clearSvgPathCache();
});

module.exports = {
    canvas,
    DrawContext,
    clearSvgPathCache,
    measureTextOnHandle,
};
