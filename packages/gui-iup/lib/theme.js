"use strict";

// Live OS system theme (`gui.theme`) and `--sys-*` CSS variable tokens (ADR-0018).
//
// Reads native IUP global color/font attributes (`DLGBGCOLOR`, `DLGFGCOLOR`, `TXTBGCOLOR`,
// `ACCENTCOLOR`, `ERRORCOLOR`, `DARKMODE`, etc.), derives contrast-safe semantic tokens,
// manages global StyleSheets (`use` / `addCss` / `addCssFile`), and triggers coalesced
// repaints on all mounted `surface` widgets whenever the OS appearance or tokens change.

const fs = require("fs");
const { symbols } = require("./binding");
const { open, addTeardownHook, addAppearanceHook } = require("./events");
const {
    parseColor,
    formatCssColor,
    contrastColor,
    mixColors,
    shadeColor,
    withAlpha,
    styleSheet,
} = require("./css");

const VALID_APPEARANCES = new Set(["system", "light", "dark"]);

const LIGHT_DEFAULTS = Object.freeze({
    bg: { r: 240, g: 240, b: 240, a: 255 },
    fg: { r: 0, g: 0, b: 0, a: 255 },
    surface: { r: 255, g: 255, b: 255, a: 255 },
    surfaceFg: { r: 0, g: 0, b: 0, a: 255 },
    accent: { r: 0, g: 122, b: 255, a: 255 },
    selection: { r: 179, g: 215, b: 255, a: 255 },
    link: { r: 0, g: 104, b: 218, a: 255 },
    danger: { r: 255, g: 59, b: 48, a: 255 },
});

const DARK_DEFAULTS = Object.freeze({
    bg: { r: 32, g: 32, b: 32, a: 255 },
    fg: { r: 255, g: 255, b: 255, a: 255 },
    surface: { r: 45, g: 45, b: 45, a: 255 },
    surfaceFg: { r: 255, g: 255, b: 255, a: 255 },
    accent: { r: 10, g: 132, b: 255, a: 255 },
    selection: { r: 63, g: 99, b: 139, a: 255 },
    link: { r: 65, g: 156, b: 255, a: 255 },
    danger: { r: 255, g: 69, b: 58, a: 255 },
});

function readGlobalColor(name, fallback) {
    try {
        const raw = symbols.IupGetGlobal(name);
        if (raw) {
            const parsed = parseColor(raw);
            if (parsed) return parsed;
        }
    } catch {
        // Ignore if IUP not yet opened.
    }
    return { ...fallback };
}

function readGlobalString(name, fallback) {
    try {
        const raw = symbols.IupGetGlobal(name);
        if (raw && raw.length > 0) return raw;
    } catch {
        // Ignore if IUP not yet opened.
    }
    return fallback;
}

let isDark = false;
let sysVars = {};
const appVars = {};
const sheets = [];
const listeners = new Set();
const surfaceSubscribers = new Set();
let notifyScheduled = false;
let initialized = false;

function computeSystemTokens() {
    open();
    const darkStr = readGlobalString("DARKMODE", "NO");
    isDark = darkStr.toUpperCase() === "YES";
    const fb = isDark ? DARK_DEFAULTS : LIGHT_DEFAULTS;

    const bg = readGlobalColor("DLGBGCOLOR", fb.bg);
    const fg = readGlobalColor("DLGFGCOLOR", fb.fg);
    const surface = readGlobalColor("TXTBGCOLOR", fb.surface);
    const surfaceFg = readGlobalColor("TXTFGCOLOR", fb.surfaceFg);
    const accent = readGlobalColor("ACCENTCOLOR", fb.accent);
    const selection = readGlobalColor("TXTHLCOLOR", fb.selection);
    const link = readGlobalColor("LINKFGCOLOR", fb.link);
    const danger = readGlobalColor("ERRORCOLOR", fb.danger);

    const fontFamily = readGlobalString("DEFAULTFONTFACE", "Helvetica");
    const fontSizeRaw = readGlobalString("DEFAULTFONTSIZE", "13");
    const fontSizeNum = Number.parseInt(fontSizeRaw, 10) || 13;

    const accentFg = contrastColor(accent);
    const accentHover = shadeColor(accent, isDark ? 0.1 : -0.1);
    const accentActive = shadeColor(accent, isDark ? 0.18 : -0.18);
    const mutedFg = mixColors(fg, bg, 0.4);
    const border = withAlpha(fg, isDark ? 0.22 : 0.16);
    const borderStrong = withAlpha(fg, isDark ? 0.36 : 0.28);
    const hoverBg = withAlpha(fg, isDark ? 0.1 : 0.07);
    const activeBg = withAlpha(fg, isDark ? 0.16 : 0.13);
    const focusRing = withAlpha(accent, 0.5);

    sysVars = {
        "--sys-bg": formatCssColor(bg),
        "--sys-fg": formatCssColor(fg),
        "--sys-surface": formatCssColor(surface),
        "--sys-surface-fg": formatCssColor(surfaceFg),
        "--sys-accent": formatCssColor(accent),
        "--sys-accent-fg": formatCssColor(accentFg),
        "--sys-accent-hover": formatCssColor(accentHover),
        "--sys-accent-active": formatCssColor(accentActive),
        "--sys-selection": formatCssColor(selection),
        "--sys-link": formatCssColor(link),
        "--sys-danger": formatCssColor(danger),
        "--sys-muted-fg": formatCssColor(mutedFg),
        "--sys-border": formatCssColor(border),
        "--sys-border-strong": formatCssColor(borderStrong),
        "--sys-hover-bg": formatCssColor(hoverBg),
        "--sys-active-bg": formatCssColor(activeBg),
        "--sys-focus-ring": formatCssColor(focusRing),
        "--sys-font-family": fontFamily,
        "--sys-font-size": `${fontSizeNum}px`,
        "--sys-radius": "6px",
    };
    initialized = true;
}

function ensureInitialized() {
    if (!initialized) computeSystemTokens();
}

function scheduleNotify() {
    if (notifyScheduled) return;
    notifyScheduled = true;
    queueMicrotask(() => {
        notifyScheduled = false;
        for (const fn of Array.from(surfaceSubscribers)) {
            fn();
        }
        for (const fn of Array.from(listeners)) {
            fn(theme);
        }
    });
}

const theme = {
    get isDark() {
        ensureInitialized();
        return isDark;
    },

    get appearance() {
        open();
        const raw = readGlobalString("APPEARANCE", "SYSTEM").toLowerCase();
        return VALID_APPEARANCES.has(raw) ? raw : "system";
    },

    set appearance(value) {
        const mode = String(value).trim().toLowerCase();
        if (!VALID_APPEARANCES.has(mode)) {
            throw new TypeError(
                `Invalid gui.theme.appearance "${value}" (expected "system", "light", or "dark")`,
            );
        }
        open();
        symbols.IupStoreGlobal("APPEARANCE", mode.toUpperCase());
        computeSystemTokens();
        scheduleNotify();
    },

    get _sheets() {
        return sheets;
    },

    get _appVars() {
        return appVars;
    },

    getVar(name) {
        ensureInitialized();
        const key = String(name).trim();
        if (Object.prototype.hasOwnProperty.call(appVars, key)) {
            return appVars[key];
        }
        // Global sheets: latest wins, with @media (prefers-color-scheme) overriding base :root.
        for (let i = sheets.length - 1; i >= 0; i--) {
            const sheet = sheets[i];
            const mediaBucket = isDark ? sheet.darkRootVars : sheet.lightRootVars;
            if (Object.prototype.hasOwnProperty.call(mediaBucket, key)) {
                return mediaBucket[key];
            }
            if (Object.prototype.hasOwnProperty.call(sheet.rootVars, key)) {
                return sheet.rootVars[key];
            }
        }
        return sysVars[key];
    },

    setVars(vars) {
        if (!vars || typeof vars !== "object") {
            throw new TypeError("gui.theme.setVars(vars) requires an object");
        }
        ensureInitialized();
        let changed = false;
        for (const key of Object.keys(vars)) {
            const val = vars[key];
            if (!key.startsWith("--")) {
                throw new TypeError(`CSS variable name must start with "--" (got "${key}")`);
            }
            if (val === null || val === undefined) {
                if (Object.prototype.hasOwnProperty.call(appVars, key)) {
                    delete appVars[key];
                    changed = true;
                }
            } else {
                const str = String(val);
                if (appVars[key] !== str) {
                    appVars[key] = str;
                    changed = true;
                }
            }
        }
        if (changed) scheduleNotify();
    },

    clearVars() {
        const keys = Object.keys(appVars);
        if (keys.length === 0) return;
        for (const key of keys) delete appVars[key];
        scheduleNotify();
    },

    use(sheet) {
        if (!sheet || !sheet.__isStyleSheet) {
            throw new TypeError("gui.theme.use(sheet) requires a StyleSheet from gui.styleSheet()");
        }
        ensureInitialized();
        const idx = sheets.indexOf(sheet);
        if (idx !== -1) sheets.splice(idx, 1);
        sheets.push(sheet);
        scheduleNotify();
        return () => theme.unuse(sheet);
    },

    unuse(sheet) {
        const idx = sheets.indexOf(sheet);
        if (idx === -1) return;
        sheets.splice(idx, 1);
        scheduleNotify();
    },

    addCss(cssText) {
        return theme.use(styleSheet(cssText));
    },

    addCssFile(filePath) {
        const text = fs.readFileSync(filePath, "utf8");
        return theme.addCss(text);
    },

    onChange(fn) {
        if (typeof fn !== "function") {
            throw new TypeError("gui.theme.onChange(fn) requires a function");
        }
        ensureInitialized();
        listeners.add(fn);
        return () => {
            listeners.delete(fn);
        };
    },

    refresh() {
        computeSystemTokens();
        scheduleNotify();
    },

    _subscribeSurface(fn) {
        ensureInitialized();
        surfaceSubscribers.add(fn);
        return () => {
            surfaceSubscribers.delete(fn);
        };
    },

    _resetForClose() {
        initialized = false;
        surfaceSubscribers.clear();
    },
};

addAppearanceHook(() => {
    theme.refresh();
});

addTeardownHook(() => {
    theme._resetForClose();
});

module.exports = { theme };
