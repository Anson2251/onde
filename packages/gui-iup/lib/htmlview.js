"use strict";

// Scrollable, selectable HTML viewport built on `surface` plus the optional
// @onde/litehtml plugin. The plugin is loaded lazily so gui-iup remains usable
// without it; calling htmlview() without LiteHTML throws a clear error.

const { constants, symbols } = require("./binding");
const { surface } = require("./surface");
const { clipboard, menu, item } = require("./widgets");
const { parseRadius } = require("./css");
const { theme } = require("./theme");

const WHEEL_STEP = 10;
const SCROLLBAR_LINE_STEP = 1;
const LINE_STEP = 36;
const FRAME_INTERVAL_MS = 8; // ~120 Hz display-cadence pacing for continuous scrolling
const KEY_HOME = 0xff50;
const KEY_UP = 0xff52;
const KEY_DOWN = 0xff54;
const KEY_PAGE_UP = 0xff55;
const KEY_PAGE_DOWN = 0xff56;
const KEY_END = 0xff57;
const KEY_ESCAPE = 0xff1b;

const HTMLVIEW_DEFAULT_STYLE = Object.freeze({
    background: "var(--sys-surface)",
    border: "1px solid var(--sys-border)",
    padding: 0,
});

let litehtml = null;

function loadLiteHtml() {
    if (litehtml) return litehtml;
    try {
        litehtml = require("onde:plugin/@onde/litehtml");
    } catch (error) {
        const failure = new Error(
            "gui.htmlview requires the @onde/litehtml plugin. " +
                "Install and enable @onde/litehtml for this app, then restart it.",
        );
        failure.cause = error;
        throw failure;
    }
    return litehtml;
}

function devicePixelRatio() {
    const ratio = Number(symbols.iupdrvGetDevicePixelRatio());
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

function normalizeHtml(value) {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string") {
        throw new TypeError("htmlview html must be a string");
    }
    return value;
}

const THEME_VARIABLES = Object.freeze([
    "--sys-bg",
    "--sys-fg",
    "--sys-surface",
    "--sys-surface-fg",
    "--sys-accent",
    "--sys-accent-fg",
    "--sys-accent-hover",
    "--sys-accent-active",
    "--sys-selection",
    "--sys-link",
    "--sys-danger",
    "--sys-muted-fg",
    "--sys-border",
    "--sys-border-strong",
    "--sys-hover-bg",
    "--sys-active-bg",
    "--sys-focus-ring",
    "--sys-font-family",
    "--sys-font-size",
    "--sys-radius",
]);

function themeStyleSheet(activeTheme = theme) {
    const variables = THEME_VARIABLES.map((name) => `  ${name}: ${activeTheme.getVar(name)};`).join(
        "\n",
    );
    // LiteHTML does not substitute var() in its document-level ::selection
    // style, so emit resolved selection colors instead.
    const selectionBackground = activeTheme.getVar("--sys-selection");
    const selectionForeground = activeTheme.getVar("--sys-surface-fg");
    return `:root {
${variables}
}
html, body { margin: 0; padding: 0; }
html { background: var(--sys-surface); }
body {
  background: var(--sys-surface);
  color: var(--sys-surface-fg);
  font-family: sans-serif;
  font-size: var(--sys-font-size);
  line-height: 1.45;
  word-wrap: break-word;
  padding: 12px 16px 16px 16px;
}
::selection { background-color: ${selectionBackground}; color: ${selectionForeground}; }
h1, h2, h3, h4, h5, h6 { font-weight: bold; }
h1 { font-size: 1.69em; line-height: 1.22; margin: 0 0 8px 0; }
h2 { font-size: 1.31em; line-height: 1.28; margin: 16px 0 6px 0; padding-bottom: 3px;
     border-bottom: 1px solid var(--sys-border); }
h3 { font-size: 1.08em; line-height: 1.3; margin: 12px 0 4px 0; }
h4, h5, h6 { font-size: 1em; margin: 10px 0 4px 0; }
p { margin: 0 0 8px 0; }
strong { font-weight: bold; }
em { font-style: italic; }
tt, kbd, samp { font-family: inherit; }
a { color: var(--sys-link); text-decoration: underline; }
code {
  font-family: Menlo, monospace;
  font-size: 0.92em;
  background: var(--sys-hover-bg);
  color: inherit;
  padding: 1px 3px;
  border-radius: var(--sys-radius);
}
pre {
  margin: 0 0 8px 0;
  padding: 8px 10px;
  background: var(--sys-hover-bg);
  border: 1px solid var(--sys-border);
  border-radius: var(--sys-radius);
  color: inherit;
  white-space: pre-wrap;
  font-family: Menlo, monospace;
  font-size: 0.92em;
  line-height: 1.4;
}
pre code { background: transparent; color: inherit; padding: 0; font-size: inherit; }
blockquote {
  margin: 0 0 8px 0;
  padding: 1px 0 1px 10px;
  border-left: 3px solid var(--sys-accent);
  color: var(--sys-muted-fg);
}
ul, ol { margin: 0 0 8px 0; padding-left: 20px; }
li { margin: 0 0 2px 0; }
table {
  border-collapse: collapse;
  width: 100%;
  margin: 8px 0 10px 0;
  font-size: 0.92em;
  line-height: 1.4;
}
th {
  background: var(--sys-hover-bg);
  font-weight: bold;
  text-align: left;
}
th, td {
  border: 1px solid var(--sys-border-strong);
  padding: 4px 6px;
  vertical-align: top;
  word-wrap: break-word;
}
hr { height: 0; border: 0; border-top: 1px solid var(--sys-border); margin: 12px 0; }
sub, sup { font-size: 0.77em; }
`;
}

function injectThemeStyle(html, activeTheme = theme) {
    const style = `<style data-iup-theme="htmlview">${themeStyleSheet(activeTheme)}</style>`;
    const headOpen = /<head\b[^>]*>/i.exec(html);
    if (headOpen) {
        const at = headOpen.index + headOpen[0].length;
        return `${html.slice(0, at)}\n${style}${html.slice(at)}`;
    }
    const htmlOpen = /<html\b[^>]*>/i.exec(html);
    if (htmlOpen) {
        const at = htmlOpen.index + htmlOpen[0].length;
        return `${html.slice(0, at)}<head>${style}</head>${html.slice(at)}`;
    }
    if (/<body\b/i.test(html)) return `${style}${html}`;
    return `<!doctype html><html><head><meta charset="utf-8">${style}</head><body>${html}</body></html>`;
}

function optionalCallback(value, name) {
    if (value === undefined || value === null) return null;
    if (typeof value !== "function") {
        throw new TypeError(`htmlview ${name} must be a function`);
    }
    return value;
}

function selectionModifiers(event) {
    let modifiers = 0;
    if (event.shift) modifiers |= 1;
    if (event.ctrl || event.meta) modifiers |= 2;
    return modifiers;
}

function htmlview(textOrOptions, maybeOptions) {
    let opts;
    if (typeof textOrOptions === "string") {
        opts = { ...maybeOptions, html: textOrOptions };
    } else if (textOrOptions && typeof textOrOptions === "object") {
        opts = { ...textOrOptions };
    } else if (textOrOptions === undefined || textOrOptions === null) {
        opts = {};
    } else {
        throw new TypeError("htmlview expects an HTML string or an options object");
    }

    const lite = loadLiteHtml();
    const {
        html: htmlOption = "",
        baseUrl: baseUrlOption = "",
        resetKey: resetKeyOption,
        onLink: onLinkOption = null,
        onSelectionChange: onSelectionOption = null,
        onCopy: onCopyOption = null,
        contextMenu: contextMenuOption = true,
        style: styleOption,
        ...surfaceOptions
    } = opts;

    let currentHtml = normalizeHtml(htmlOption);
    let currentBaseUrl = typeof baseUrlOption === "string" ? baseUrlOption : "";
    let currentResetKey = resetKeyOption;
    let onLinkCallback = optionalCallback(onLinkOption, "onLink");
    let onSelectionCallback = optionalCallback(onSelectionOption, "onSelectionChange");
    let onCopyCallback = optionalCallback(onCopyOption, "onCopy");
    let contextMenuEnabled = Boolean(contextMenuOption);
    let doc = lite.createDocument(injectThemeStyle(currentHtml), { baseUrl: currentBaseUrl });

    let el = null;
    let frame = null;
    let viewportHeight = 0;
    let scrollTopValue = 0;
    let scrollBarContentHeight = 1;
    let scrollBarPageHeight = 1;
    let wheelRemainder = 0;
    let lastScrollPaintAt = 0;
    let scrollFrameTimer = null;
    let paintRect = { x: 0, y: 0, width: 0, height: 0 };
    let lastSelectionText = "";
    let unsubscribeTheme = null;
    const pointer = {
        down: false,
        moved: false,
        startX: 0,
        startY: 0,
        clickCount: 0,
        lastClickTime: 0,
        lastClickX: 0,
        lastClickY: 0,
    };

    function syncScrollBarPosition() {
        if (!el || el.destroyed) return;
        const current = Number(el.scrollPosition);
        if (!Number.isFinite(current) || Math.abs(current - scrollTopValue) > 0.01) {
            el.scrollPosition = scrollTopValue;
        }
    }

    function snapScroll(value) {
        // LiteHTML calls pos.round() in logical CSS pixels during text draw; snapping
        // to whole logical pixels prevents text wobble and enables pixel-exact row shifting.
        return Math.round(value);
    }

    function cancelScrollFrame() {
        if (scrollFrameTimer !== null) {
            clearTimeout(scrollFrameTimer);
            scrollFrameTimer = null;
        }
    }

    function scheduleScrollRedraw() {
        if (!el || el.destroyed) return;
        syncScrollBarPosition();
        const now = Date.now();
        const elapsed = now - lastScrollPaintAt;
        if (elapsed >= FRAME_INTERVAL_MS) {
            cancelScrollFrame();
            lastScrollPaintAt = now;
            el.redraw();
            return;
        }
        if (scrollFrameTimer !== null) return;
        scrollFrameTimer = setTimeout(() => {
            scrollFrameTimer = null;
            if (!el || el.destroyed) return;
            lastScrollPaintAt = Date.now();
            el.redraw();
        }, FRAME_INTERVAL_MS - elapsed);
    }

    function redraw() {
        cancelScrollFrame();
        if (el && !el.destroyed) {
            syncScrollBarPosition();
            el.redraw();
        }
    }

    function updateScrollBarMetrics() {
        if (!el || el.destroyed || !frame) return false;
        const contentHeight = Math.max(frame.contentHeight, viewportHeight, 1);
        const pageHeight = Math.max(viewportHeight, 1);
        if (contentHeight === scrollBarContentHeight && pageHeight === scrollBarPageHeight) {
            return false;
        }
        scrollBarContentHeight = contentHeight;
        scrollBarPageHeight = pageHeight;
        el.scrollMax = contentHeight;
        // Re-apply DY after YMAX so IUP refreshes the native scroller range.
        el.scrollPage = pageHeight;
        return true;
    }

    function maxScroll() {
        return frame ? Math.max(0, frame.contentHeight - viewportHeight) : 0;
    }

    function selectionText() {
        if (!doc || !frame) return "";
        return doc.selectionText();
    }

    function notifySelectionChange() {
        const text = selectionText();
        if (text === lastSelectionText) return;
        lastSelectionText = text;
        if (onSelectionCallback) onSelectionCallback(text.length > 0, text);
    }

    function setCursor(cursor) {
        if (!el || el.destroyed) return;
        const next = cursor === "text" || cursor === "pointer" ? cursor : "default";
        if (el.cursor !== next) el.cursor = next;
    }

    function contentPoint(event, clampToContent) {
        const rect = paintRect;
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        let x = event.x - rect.x;
        let y = event.y - rect.y;
        if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) {
            if (!clampToContent) return null;
            x = Math.min(Math.max(x, 0), rect.width - 0.01);
            y = Math.min(Math.max(y, 0), rect.height - 0.01);
        }
        return { x, y };
    }

    function scrollBy(delta) {
        if (!doc || !frame) return false;
        const clamped = Math.min(maxScroll(), Math.max(0, scrollTopValue + Number(delta || 0)));
        const next = snapScroll(clamped);
        if (!Number.isFinite(next) || Math.abs(next - scrollTopValue) < 1e-4) return false;
        scrollTopValue = next;
        return true;
    }

    function setScrollTop(value) {
        const number = Number(value);
        if (!Number.isFinite(number)) throw new TypeError("htmlview scrollTop must be finite");
        const clamped = frame ? Math.min(maxScroll(), Math.max(0, number)) : Math.max(0, number);
        const next = snapScroll(clamped);
        if (Math.abs(next - scrollTopValue) < 1e-4) return;
        scrollTopValue = next;
        redraw();
    }

    function selectAllInternal() {
        if (!doc || !frame) return false;
        const changed = doc.selectAll();
        if (changed) {
            redraw();
            notifySelectionChange();
        }
        return changed;
    }

    function clearSelectionInternal() {
        if (!doc || !frame) return false;
        const changed = doc.clearSelection();
        if (changed) {
            redraw();
            notifySelectionChange();
        }
        return changed;
    }

    function copySelectionInternal() {
        const text = selectionText();
        if (!text) return null;
        clipboard.writeText(text);
        if (onCopyCallback) onCopyCallback(text);
        return text;
    }

    function showContextMenu() {
        const hasSelection = selectionText().length > 0;
        const contextMenu = menu([
            item("Copy\tCtrl+C", { active: hasSelection, onClick: copySelectionInternal }),
            item("Select All\tCtrl+A", { onClick: selectAllInternal }),
        ]);
        try {
            contextMenu.popup(constants.IUP_MOUSEPOS, constants.IUP_MOUSEPOS);
        } finally {
            contextMenu.destroy();
        }
    }

    function replaceDocument(nextDocument, resetScroll = false) {
        doc.setHtml(nextDocument);
        frame = null;
        pointer.down = false;
        pointer.moved = false;
        pointer.clickCount = 0;
        if (resetScroll) scrollTopValue = 0;
        notifySelectionChange();
        redraw();
        return true;
    }

    function setHtmlInternal(value, resetScroll = false) {
        const next = normalizeHtml(value);
        if (next === currentHtml) {
            if (resetScroll && scrollTopValue !== 0) {
                scrollTopValue = 0;
                redraw();
                return true;
            }
            return false;
        }
        currentHtml = next;
        return replaceDocument(injectThemeStyle(next), resetScroll);
    }

    function refreshTheme(activeTheme) {
        if (!doc) return;
        replaceDocument(injectThemeStyle(currentHtml, activeTheme || theme), false);
    }

    function rebuildDocument(baseUrl) {
        const previous = doc;
        const next = lite.createDocument(injectThemeStyle(currentHtml), { baseUrl });
        doc = next;
        if (previous) previous.dispose();
        currentBaseUrl = baseUrl;
        frame = null;
        pointer.down = false;
        notifySelectionChange();
        redraw();
    }

    function handlePaint(g, info) {
        if (!doc) return;
        const rect = info.contentRect || {
            x: 0,
            y: 0,
            width: info.width,
            height: info.height,
        };
        const width = rect.width;
        const height = rect.height;
        if (!(width > 0) || !(height > 0)) return;
        paintRect = { x: rect.x, y: rect.y, width, height };
        viewportHeight = height;
        const scale = Math.min(4, Math.max(1, devicePixelRatio()));
        const nativeScrollTop = Number(el.scrollPosition);
        if (Number.isFinite(nativeScrollTop)) {
            if (Math.abs(nativeScrollTop - scrollTopValue) > 1e-4) {
                scrollTopValue = snapScroll(nativeScrollTop);
            }
        }
        frame = doc.render({
            width,
            height,
            scrollTop: scrollTopValue,
            scale,
            premultiplied: true,
        });
        scrollTopValue = frame.scrollTop;
        g.save();
        let radius = 0;
        if (info.style && info.style.borderRadiusRaw) {
            radius = parseRadius(info.style.borderRadiusRaw, info.width, info.height);
            const bw = info.style.border && info.style.border.width ? info.style.border.width : 0;
            radius = Math.max(0, radius - bw);
        }
        if (radius > 0) {
            g.clipRoundRect(rect.x, rect.y, width, height, radius);
        } else {
            g.clipRect(rect.x, rect.y, width, height);
        }
        g.blitRGBA(
            frame.pixels,
            rect.x,
            rect.y,
            width,
            height,
            frame.pixelWidth,
            frame.pixelHeight,
            { premultiplied: frame.premultiplied },
        );
        g.restore();
        updateScrollBarMetrics();
        syncScrollBarPosition();
    }

    function handleWheel(event) {
        const rawDelta = -Number(event.delta || 0);
        const scaled = event && event.precise ? rawDelta : rawDelta * WHEEL_STEP;
        wheelRemainder += scaled;
        const step = Math.trunc(wheelRemainder);
        if (step === 0) return;
        wheelRemainder -= step;
        if (scrollBy(step)) scheduleScrollRedraw();
    }

    function handleScroll(event) {
        const next = Number(event && event.y);
        if (!Number.isFinite(next)) return;
        const clamped = snapScroll(Math.min(maxScroll(), Math.max(0, next)));
        if (Math.abs(clamped - scrollTopValue) < 1e-4) return;
        scrollTopValue = clamped;
        scheduleScrollRedraw();
    }

    function handleKey(event) {
        if (event.key === KEY_ESCAPE) {
            clearSelectionInternal();
            return;
        }
        let delta = 0;
        if (event.key === KEY_DOWN) delta = LINE_STEP;
        else if (event.key === KEY_UP) delta = -LINE_STEP;
        else if (event.key === KEY_PAGE_DOWN) delta = Math.max(60, viewportHeight * 0.85);
        else if (event.key === KEY_PAGE_UP) delta = -Math.max(60, viewportHeight * 0.85);
        else if (event.key === KEY_HOME) {
            if (scrollTopValue !== 0) {
                scrollTopValue = 0;
                redraw();
            }
            return;
        } else if (event.key === KEY_END) delta = maxScroll() - scrollTopValue;
        else return;
        if (scrollBy(delta)) redraw();
    }

    function handlePointerDown(event) {
        if (event.button === 3) {
            pointer.clickCount = 0;
            if (contextMenuEnabled) showContextMenu();
            return;
        }
        if (event.button !== 1) return;
        const point = contentPoint(event, false);
        if (!point) return;
        const now = Date.now();
        const repeated =
            event.doubleClick ||
            (now - pointer.lastClickTime <= 500 &&
                Math.abs(event.x - pointer.lastClickX) <= 5 &&
                Math.abs(event.y - pointer.lastClickY) <= 5);
        pointer.clickCount = repeated ? Math.min(3, pointer.clickCount + 1) : 1;
        pointer.lastClickTime = now;
        pointer.lastClickX = event.x;
        pointer.lastClickY = event.y;
        pointer.down = true;
        pointer.moved = false;
        pointer.startX = event.x;
        pointer.startY = event.y;
        const modifiers = selectionModifiers(event);
        doc.mouseDown(point.x, point.y, modifiers);
        if (pointer.clickCount === 3) {
            doc.selectLine(point.x, point.y);
        } else if (pointer.clickCount === 2) {
            doc.doubleClick(point.x, point.y, modifiers);
        }
        redraw();
    }

    function handlePointerMove(event) {
        const point = contentPoint(event, pointer.down);
        if (!point) {
            setCursor("default");
            return;
        }
        const cursor = doc.hover(point.x, point.y);
        setCursor(cursor);
        if (!pointer.down) return;
        const dx = event.x - pointer.startX;
        const dy = event.y - pointer.startY;
        if (dx * dx + dy * dy > 9) pointer.moved = true;
        redraw();
    }

    function handlePointerUp(event) {
        if (event.button !== 1 || !pointer.down) return;
        pointer.down = false;
        const moved = pointer.moved;
        pointer.moved = false;
        const point = contentPoint(event, true);
        const url = point ? doc.mouseUp(point.x, point.y, selectionModifiers(event)) : null;
        redraw();
        notifySelectionChange();
        if (!moved && pointer.clickCount < 2 && url && onLinkCallback) onLinkCallback(url);
    }

    function handlePointerLeave() {
        if (!pointer.down) setCursor("default");
    }

    const events = {
        onPaint: handlePaint,
        onWheel: handleWheel,
        onScroll: handleScroll,
        onKey: handleKey,
        onPointerDown: handlePointerDown,
        onPointerMove: handlePointerMove,
        onPointerUp: handlePointerUp,
        onPointerLeave: handlePointerLeave,
    };

    try {
        el = surface(
            {
                ...surfaceOptions,
                style: styleOption === undefined ? HTMLVIEW_DEFAULT_STYLE : styleOption,
                scrollbar: "vertical",
                scrollAutoHide: true,
                scrollMin: 0,
                scrollMax: 1,
                scrollPage: 1,
                scrollPosition: 0,
                scrollLineStep: SCROLLBAR_LINE_STEP,
                ...events,
            },
            undefined,
            "htmlview",
        );
    } catch (error) {
        doc.dispose();
        throw error;
    }

    const raw = el._raw;
    Object.defineProperties(raw, {
        html: {
            enumerable: true,
            get: () => currentHtml,
            set: (value) => {
                setHtmlInternal(value, false);
            },
        },
        resetKey: {
            enumerable: true,
            get: () => currentResetKey,
            set: (value) => {
                if (Object.is(value, currentResetKey)) return;
                currentResetKey = value;
                if (scrollTopValue !== 0) {
                    scrollTopValue = 0;
                    redraw();
                }
            },
        },
        baseUrl: {
            enumerable: true,
            get: () => currentBaseUrl,
            set: (value) => {
                const next = typeof value === "string" ? value : "";
                if (next === currentBaseUrl) return;
                rebuildDocument(next);
            },
        },
        scrollTop: {
            enumerable: true,
            get: () => scrollTopValue,
            set: setScrollTop,
        },
        contentHeight: {
            enumerable: true,
            get: () => (frame ? frame.contentHeight : 0),
        },
        viewportHeight: {
            enumerable: true,
            get: () => viewportHeight,
        },
        maxScroll: {
            enumerable: true,
            get: maxScroll,
        },
        onLink: {
            enumerable: true,
            get: () => onLinkCallback,
            set: (value) => {
                onLinkCallback = optionalCallback(value, "onLink");
            },
        },
        onSelectionChange: {
            enumerable: true,
            get: () => onSelectionCallback,
            set: (value) => {
                onSelectionCallback = optionalCallback(value, "onSelectionChange");
            },
        },
        onCopy: {
            enumerable: true,
            get: () => onCopyCallback,
            set: (value) => {
                onCopyCallback = optionalCallback(value, "onCopy");
            },
        },
        contextMenu: {
            enumerable: true,
            get: () => contextMenuEnabled,
            set: (value) => {
                contextMenuEnabled = Boolean(value);
            },
        },
        setHtml: {
            enumerable: false,
            value: (value, options) => {
                const resetScroll =
                    options && typeof options === "object" ? Boolean(options.resetScroll) : false;
                return setHtmlInternal(value, resetScroll);
            },
        },
        scrollBy: {
            enumerable: false,
            value: (delta) => {
                if (!scrollBy(delta)) return false;
                redraw();
                return true;
            },
        },
        selectAll: { enumerable: false, value: selectAllInternal },
        clearSelection: { enumerable: false, value: clearSelectionInternal },
        selectionText: { enumerable: false, value: selectionText },
        copySelection: { enumerable: false, value: copySelectionInternal },
    });

    unsubscribeTheme = theme.onChange((activeTheme) => {
        if (!el || el.destroyed) return;
        refreshTheme(activeTheme);
    });

    raw._destroyHooks.push(() => {
        cancelScrollFrame();
        if (unsubscribeTheme) {
            unsubscribeTheme();
            unsubscribeTheme = null;
        }
        if (doc) {
            doc.dispose();
            doc = null;
        }
        el = null;
        frame = null;
    });

    return el;
}

module.exports = { htmlview, HTMLVIEW_DEFAULT_STYLE };
