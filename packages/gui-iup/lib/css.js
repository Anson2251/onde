"use strict";

// Focused CSS subset (Onde-CSS-1), value parsers, var() resolver, stylesheet parser,
// and reactive CSS-in-JS Proxy for @onde/gui-iup `surface` widgets (ADR-0018).

const REACTIVE_STYLE_SYM = Symbol("onde.gui.reactiveStyle");
const REACTIVE_META_SYM = Symbol("onde.gui.reactiveStyleMeta");

const NAMED_COLORS = Object.freeze({
    transparent: { r: 0, g: 0, b: 0, a: 0 },
    black: { r: 0, g: 0, b: 0, a: 255 },
    white: { r: 255, g: 255, b: 255, a: 255 },
    red: { r: 255, g: 0, b: 0, a: 255 },
    green: { r: 0, g: 128, b: 0, a: 255 },
    blue: { r: 0, g: 0, b: 255, a: 255 },
    yellow: { r: 255, g: 255, b: 0, a: 255 },
    cyan: { r: 0, g: 255, b: 255, a: 255 },
    aqua: { r: 0, g: 255, b: 255, a: 255 },
    magenta: { r: 255, g: 0, b: 255, a: 255 },
    fuchsia: { r: 255, g: 0, b: 255, a: 255 },
    gray: { r: 128, g: 128, b: 128, a: 255 },
    grey: { r: 128, g: 128, b: 128, a: 255 },
    silver: { r: 192, g: 192, b: 192, a: 255 },
    orange: { r: 255, g: 165, b: 0, a: 255 },
    purple: { r: 128, g: 0, b: 128, a: 255 },
    pink: { r: 255, g: 192, b: 203, a: 255 },
    navy: { r: 0, g: 0, b: 128, a: 255 },
    teal: { r: 0, g: 128, b: 128, a: 255 },
    lime: { r: 0, g: 255, b: 0, a: 255 },
    maroon: { r: 128, g: 0, b: 0, a: 255 },
    olive: { r: 128, g: 128, b: 0, a: 255 },
});

const VALID_PSEUDOS = new Set(["hover", "active", "checked", "focus", "disabled"]);

const CURSOR_MAP = Object.freeze({
    default: "ARROW",
    arrow: "ARROW",
    pointer: "HAND",
    hand: "HAND",
    text: "TEXT",
    ibeam: "TEXT",
    move: "MOVE",
    crosshair: "CROSS",
    cross: "CROSS",
    "not-allowed": "NO",
    no: "NO",
});

const DIRECTION_ANGLES = Object.freeze({
    "to top": 0,
    "to top right": 45,
    "to right top": 45,
    "to right": 90,
    "to bottom right": 135,
    "to right bottom": 135,
    "to bottom": 180,
    "to bottom left": 225,
    "to left bottom": 225,
    "to left": 270,
    "to top left": 315,
    "to left top": 315,
});

const BORDER_STYLES = new Set(["none", "solid", "dashed", "dotted"]);

// --- Color parsing & math ---------------------------------------------------------------------

function clampByte(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(255, Math.round(n)));
}

function parseAlpha(token) {
    const s = String(token).trim();
    if (s.endsWith("%")) {
        const pct = Number.parseFloat(s.slice(0, -1));
        return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : 255;
    }
    const v = Number.parseFloat(s);
    if (!Number.isFinite(v)) return 255;
    return clampByte(v <= 1 ? v * 255 : v);
}

function parseColor(raw, currentColor = null) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "object" && typeof raw.r === "number") {
        return {
            r: clampByte(raw.r),
            g: clampByte(raw.g),
            b: clampByte(raw.b),
            a: raw.a === undefined ? 255 : clampByte(raw.a),
        };
    }

    const s = String(raw).trim();
    if (!s) return null;
    const lower = s.toLowerCase();

    if (lower === "currentcolor") {
        return currentColor ? { ...currentColor } : { r: 0, g: 0, b: 0, a: 255 };
    }
    if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, lower)) {
        return { ...NAMED_COLORS[lower] };
    }

    // Hex: #rgb, #rgba, #rrggbb, #rrggbbaa
    if (s[0] === "#") {
        const hex = s.slice(1);
        if (hex.length === 3 || hex.length === 4) {
            const r = Number.parseInt(hex[0] + hex[0], 16);
            const g = Number.parseInt(hex[1] + hex[1], 16);
            const b = Number.parseInt(hex[2] + hex[2], 16);
            const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) : 255;
            if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
                return { r, g, b, a };
            }
        } else if (hex.length === 6 || hex.length === 8) {
            const r = Number.parseInt(hex.slice(0, 2), 16);
            const g = Number.parseInt(hex.slice(2, 4), 16);
            const b = Number.parseInt(hex.slice(4, 6), 16);
            const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 255;
            if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
                return { r, g, b, a };
            }
        }
        return null;
    }

    // rgb(...) / rgba(...)
    const fnMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(s);
    if (fnMatch) {
        const body = fnMatch[1].trim();
        let parts;
        let alphaToken = null;
        if (body.includes(",")) {
            parts = body.split(",").map((p) => p.trim());
            if (parts.length === 4) {
                alphaToken = parts[3];
            }
        } else {
            const slash = body.split("/");
            parts = slash[0].trim().split(/\s+/);
            if (slash.length === 2) {
                alphaToken = slash[1].trim();
            }
        }
        if (parts.length >= 3) {
            const r = Number.parseFloat(parts[0]);
            const g = Number.parseFloat(parts[1]);
            const b = Number.parseFloat(parts[2]);
            if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
                const a = alphaToken !== null ? parseAlpha(alphaToken) : 255;
                return { r: clampByte(r), g: clampByte(g), b: clampByte(b), a };
            }
        }
        return null;
    }

    // IUP raw "R G B" or "R G B A"
    const iupMatch = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(\d{1,3}))?$/.exec(s);
    if (iupMatch) {
        return {
            r: clampByte(Number(iupMatch[1])),
            g: clampByte(Number(iupMatch[2])),
            b: clampByte(Number(iupMatch[3])),
            a: iupMatch[4] !== undefined ? clampByte(Number(iupMatch[4])) : 255,
        };
    }

    return null;
}

function formatIupColor(color) {
    if (!color) return "0 0 0";
    if (color.a === undefined || color.a >= 255) {
        return `${clampByte(color.r)} ${clampByte(color.g)} ${clampByte(color.b)}`;
    }
    return `${clampByte(color.r)} ${clampByte(color.g)} ${clampByte(color.b)} ${clampByte(color.a)}`;
}

function formatCssColor(color) {
    if (!color) return "transparent";
    const r = clampByte(color.r);
    const g = clampByte(color.g);
    const b = clampByte(color.b);
    const a = color.a === undefined ? 255 : clampByte(color.a);
    if (a >= 255) {
        const hex = (n) => n.toString(16).padStart(2, "0");
        return `#${hex(r)}${hex(g)}${hex(b)}`;
    }
    const alpha = Math.round((a / 255) * 1000) / 1000;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function relativeLuminance(color) {
    const channel = (v) => {
        const s = clampByte(v) / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastColor(color) {
    return relativeLuminance(color) > 0.179
        ? { r: 0, g: 0, b: 0, a: 255 }
        : { r: 255, g: 255, b: 255, a: 255 };
}

function mixColors(a, b, t) {
    const k = Math.max(0, Math.min(1, t));
    return {
        r: clampByte(a.r + (b.r - a.r) * k),
        g: clampByte(a.g + (b.g - a.g) * k),
        b: clampByte(a.b + (b.b - a.b) * k),
        a: clampByte((a.a ?? 255) + ((b.a ?? 255) - (a.a ?? 255)) * k),
    };
}

function shadeColor(color, delta) {
    // delta > 0 lightens toward white; delta < 0 darkens toward black.
    if (delta >= 0) {
        return mixColors(color, { r: 255, g: 255, b: 255, a: color.a ?? 255 }, delta);
    }
    return mixColors(color, { r: 0, g: 0, b: 0, a: color.a ?? 255 }, -delta);
}

function withAlpha(color, alpha01) {
    return {
        r: clampByte(color.r),
        g: clampByte(color.g),
        b: clampByte(color.b),
        a: clampByte(alpha01 * 255),
    };
}

// --- Value parsers ----------------------------------------------------------------------------

function normalizePropName(key) {
    if (typeof key !== "string") return key;
    if (key.startsWith("--") || key.startsWith(":")) return key;
    if (!key.includes("-")) return key;
    return key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function splitTopLevel(str, delimiter = ",") {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === "(") depth += 1;
        else if (ch === ")") depth = Math.max(0, depth - 1);
        else if (ch === delimiter && depth === 0) {
            out.push(str.slice(start, i).trim());
            start = i + 1;
        }
    }
    const tail = str.slice(start).trim();
    if (tail || out.length > 0) out.push(tail);
    return out.filter((part) => part.length > 0);
}

function parseLength(val) {
    if (val === null || val === undefined || val === "") return null;
    if (typeof val === "number") return Number.isFinite(val) ? val : null;
    const s = String(val).trim().toLowerCase();
    if (s === "auto") return null;
    if (s.endsWith("px")) {
        const n = Number.parseFloat(s.slice(0, -2));
        return Number.isFinite(n) ? n : null;
    }
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : null;
}

function parseRadius(val, width, height) {
    if (val === null || val === undefined || val === "") return 0;
    const maxR = Math.max(0, Math.min(width, height) / 2);
    if (typeof val === "number") {
        return Number.isFinite(val) ? Math.max(0, Math.min(maxR, val)) : 0;
    }
    const s = String(val).trim().toLowerCase();
    if (s === "pill") return maxR;
    if (s.endsWith("%")) {
        const pct = Number.parseFloat(s.slice(0, -1));
        if (!Number.isFinite(pct) || pct <= 0) return 0;
        return Math.min(maxR, (Math.min(width, height) * pct) / 100);
    }
    const px = parseLength(s);
    if (px === null || px <= 0) return 0;
    return Math.min(maxR, px);
}

function parsePadding(val) {
    if (val === null || val === undefined || val === "") return [0, 0, 0, 0];
    if (typeof val === "number") {
        const n = Number.isFinite(val) ? Math.max(0, val) : 0;
        return [n, n, n, n];
    }
    if (Array.isArray(val)) {
        const nums = val.map((v) => Math.max(0, parseLength(v) || 0));
        if (nums.length === 1) return [nums[0], nums[0], nums[0], nums[0]];
        if (nums.length === 2) return [nums[0], nums[1], nums[0], nums[1]];
        if (nums.length === 3) return [nums[0], nums[1], nums[2], nums[1]];
        return [nums[0] || 0, nums[1] || 0, nums[2] || 0, nums[3] || 0];
    }
    const parts = String(val)
        .trim()
        .split(/\s+/)
        .map((p) => Math.max(0, parseLength(p) || 0));
    if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
    if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
    if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0];
}

function parseGradientStops(stopTokens, currentColor) {
    const parsed = [];
    for (const token of stopTokens) {
        const trimmed = token.trim();
        if (!trimmed) continue;
        // Split optional trailing percentage (outside parens)
        let colorPart = trimmed;
        let offset = null;
        const pctMatch = /^(.*?)\s+(-?\d+(?:\.\d+)?)%$/.exec(trimmed);
        if (pctMatch) {
            colorPart = pctMatch[1].trim();
            offset = Math.max(0, Math.min(1, Number.parseFloat(pctMatch[2]) / 100));
        }
        const color = parseColor(colorPart, currentColor);
        if (!color) return null;
        parsed.push({ color, offset });
    }
    if (parsed.length < 2) return null;

    // Fill unspecified offsets linearly.
    if (parsed[0].offset === null) parsed[0].offset = 0;
    if (parsed[parsed.length - 1].offset === null) parsed[parsed.length - 1].offset = 1;
    let i = 0;
    while (i < parsed.length) {
        if (parsed[i].offset !== null) {
            i += 1;
            continue;
        }
        const prevIdx = i - 1;
        let nextIdx = i + 1;
        while (nextIdx < parsed.length && parsed[nextIdx].offset === null) {
            nextIdx += 1;
        }
        const startVal = parsed[prevIdx].offset;
        const endVal = parsed[nextIdx].offset;
        const span = nextIdx - prevIdx;
        for (let k = prevIdx + 1; k < nextIdx; k++) {
            parsed[k].offset = startVal + ((endVal - startVal) * (k - prevIdx)) / span;
        }
        i = nextIdx + 1;
    }
    return parsed;
}

function parseBackground(raw, currentColor) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s || s.toLowerCase() === "none") {
        return { type: "solid", color: { r: 0, g: 0, b: 0, a: 0 } };
    }

    const linMatch = /^linear-gradient\((.*)\)$/i.exec(s);
    if (linMatch) {
        const args = splitTopLevel(linMatch[1], ",");
        if (args.length < 2) return null;
        let angle = 180;
        let stopStart = 0;
        const firstLower = args[0].toLowerCase().replace(/\s+/g, " ");
        if (Object.prototype.hasOwnProperty.call(DIRECTION_ANGLES, firstLower)) {
            angle = DIRECTION_ANGLES[firstLower];
            stopStart = 1;
        } else if (/^-?\d+(?:\.\d+)?deg$/i.test(firstLower)) {
            angle = Number.parseFloat(firstLower.slice(0, -3));
            stopStart = 1;
        }
        const stops = parseGradientStops(args.slice(stopStart), currentColor);
        if (!stops) return null;
        return { type: "linear", angle, stops };
    }

    const radMatch = /^radial-gradient\((.*)\)$/i.exec(s);
    if (radMatch) {
        const args = splitTopLevel(radMatch[1], ",");
        if (args.length < 2) return null;
        const stops = parseGradientStops(args, currentColor);
        if (!stops) return null;
        return { type: "radial", stops };
    }

    const color = parseColor(s, currentColor);
    if (!color) return null;
    return { type: "solid", color };
}

function tokenizeSpaceOutsideParens(str) {
    const out = [];
    let depth = 0;
    let buf = "";
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === "(") {
            depth += 1;
            buf += ch;
        } else if (ch === ")") {
            depth = Math.max(0, depth - 1);
            buf += ch;
        } else if (/\s/.test(ch) && depth === 0) {
            if (buf) {
                out.push(buf);
                buf = "";
            }
        } else {
            buf += ch;
        }
    }
    if (buf) out.push(buf);
    return out;
}

function parseBorderShorthand(raw, currentColor) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s || s.toLowerCase() === "none" || s === "0") {
        return { width: 0, style: "none", color: null };
    }
    const tokens = tokenizeSpaceOutsideParens(s);
    let width = 1;
    let style = "solid";
    let color = currentColor ? { ...currentColor } : null;
    for (const tok of tokens) {
        const lower = tok.toLowerCase();
        if (BORDER_STYLES.has(lower)) {
            style = lower;
        } else if (/^\d+(?:\.\d+)?(?:px)?$/i.test(lower)) {
            width = parseLength(lower) || 0;
        } else {
            const c = parseColor(tok, currentColor);
            if (c) color = c;
        }
    }
    if (style === "none" || width <= 0) {
        return { width: 0, style: "none", color: null };
    }
    return { width, style, color };
}

const IUP_TO_CSS_CURSOR = Object.freeze({
    ARROW: "default",
    HAND: "pointer",
    TEXT: "text",
    IBEAM: "text",
    MOVE: "move",
    CROSS: "crosshair",
    NO: "not-allowed",
});

function mapCursor(cssCursor) {
    if (!cssCursor) return "ARROW";
    const key = String(cssCursor).trim().toLowerCase();
    return CURSOR_MAP[key] || "ARROW";
}

function unmapCursor(iupCursor) {
    if (!iupCursor) return "default";
    const key = String(iupCursor).trim().toUpperCase();
    return IUP_TO_CSS_CURSOR[key] || String(iupCursor).trim().toLowerCase();
}

function buildIupFont({ fontFamily, fontSize, fontWeight, fontStyle }) {
    const rawFamily = String(fontFamily || "Helvetica")
        .split(",")[0]
        .trim()
        .replace(/^["']|["']$/g, "");
    const size = Math.max(6, Math.round(parseLength(fontSize) || 13));
    const styles = [];
    const w = String(fontWeight || "normal").toLowerCase();
    if (w === "bold" || w === "bolder" || (Number.isFinite(Number(w)) && Number(w) >= 600)) {
        styles.push("Bold");
    }
    if (String(fontStyle || "normal").toLowerCase() === "italic") {
        styles.push("Italic");
    }
    return styles.length > 0 ? `${rawFamily}, ${styles.join(" ")} ${size}` : `${rawFamily}, ${size}`;
}

// --- var(--name, fallback) resolver -----------------------------------------------------------

function resolveVars(value, lookupVar, visited = new Set()) {
    if (typeof value !== "string" || !value.includes("var(")) return value;
    let out = "";
    let i = 0;
    while (i < value.length) {
        const idx = value.indexOf("var(", i);
        if (idx === -1) {
            out += value.slice(i);
            break;
        }
        out += value.slice(i, idx);
        // Find matching closing paren
        let depth = 1;
        let j = idx + 4;
        while (j < value.length && depth > 0) {
            if (value[j] === "(") depth += 1;
            else if (value[j] === ")") depth -= 1;
            j += 1;
        }
        if (depth !== 0) {
            // Unclosed var( — emit literally
            out += value.slice(idx);
            break;
        }
        const inner = value.slice(idx + 4, j - 1);
        // Split first comma at depth 0 for fallback
        let commaPos = -1;
        let innerDepth = 0;
        for (let k = 0; k < inner.length; k++) {
            if (inner[k] === "(") innerDepth += 1;
            else if (inner[k] === ")") innerDepth = Math.max(0, innerDepth - 1);
            else if (inner[k] === "," && innerDepth === 0) {
                commaPos = k;
                break;
            }
        }
        const varName = (commaPos === -1 ? inner : inner.slice(0, commaPos)).trim();
        const fallback = commaPos === -1 ? null : inner.slice(commaPos + 1).trim();

        let resolved = undefined;
        if (varName.startsWith("--") && !visited.has(varName)) {
            const raw = lookupVar(varName);
            if (raw !== undefined && raw !== null && raw !== "") {
                const nextVisited = new Set(visited);
                nextVisited.add(varName);
                const expanded = resolveVars(String(raw), lookupVar, nextVisited);
                if (expanded !== "") {
                    resolved = expanded;
                }
            }
        }
        if (resolved === undefined) {
            resolved = fallback !== null ? resolveVars(fallback, lookupVar, visited) : "";
        }
        out += resolved;
        i = j;
    }
    return out;
}

// --- Selector & stylesheet parser (Onde-CSS-1) ------------------------------------------------

function computePseudoRank(pseudos) {
    if (pseudos.length === 0) return 0;
    const has = (p) => pseudos.includes(p);
    if (has("disabled")) return 6;
    if (has("focus")) return 5;
    if (has("active")) return 4;
    if (has("checked") && has("hover")) return 3;
    if (has("hover")) return 2;
    if (has("checked")) return 1;
    return 0;
}

function parseSingleSelector(raw) {
    const s = raw.trim();
    if (!s) return null;
    if (s === ":root") {
        return { isRoot: true };
    }
    // Reject combinators, attribute selectors, whitespace inside selector.
    if (/[\s>+~\[\]*]/.test(s)) return null;

    let pos = 0;
    let hasType = false;
    let id = null;
    const classes = [];
    const pseudos = [];

    // Optional leading type `surface`
    if (/^[a-zA-Z]/.test(s)) {
        const m = /^[a-zA-Z][a-zA-Z0-9_-]*/.exec(s);
        if (!m || m[0].toLowerCase() !== "surface") return null;
        hasType = true;
        pos = m[0].length;
    }

    while (pos < s.length) {
        const ch = s[pos];
        if (ch === "#") {
            if (id !== null) return null; // only one #id per simple selector
            const m = /^#([a-zA-Z0-9_-]+)/.exec(s.slice(pos));
            if (!m) return null;
            id = m[1];
            pos += m[0].length;
        } else if (ch === ".") {
            const m = /^\.([a-zA-Z0-9_-]+)/.exec(s.slice(pos));
            if (!m) return null;
            classes.push(m[1]);
            pos += m[0].length;
        } else if (ch === ":") {
            const m = /^:([a-zA-Z0-9_-]+)/.exec(s.slice(pos));
            if (!m || !VALID_PSEUDOS.has(m[1].toLowerCase())) return null;
            const p = m[1].toLowerCase();
            if (!pseudos.includes(p)) pseudos.push(p);
            pos += m[0].length;
        } else {
            return null;
        }
    }

    if (!hasType && id === null && classes.length === 0) return null;

    return {
        isRoot: false,
        hasType,
        id,
        classes,
        pseudos,
        pseudoRank: computePseudoRank(pseudos),
        idCount: id !== null ? 1 : 0,
        classCount: classes.length,
        typeCount: hasType ? 1 : 0,
        pseudoCount: pseudos.length,
    };
}

function parseDeclarationList(block) {
    const declarations = {};
    const customProps = {};
    // Split on `;` outside parentheses
    const entries = splitTopLevel(block, ";");
    for (const entry of entries) {
        const colon = entry.indexOf(":");
        if (colon === -1) continue;
        const prop = entry.slice(0, colon).trim();
        const val = entry.slice(colon + 1).trim();
        if (!prop || !val) continue;
        if (prop.startsWith("--")) {
            customProps[prop] = val;
        } else {
            const norm = normalizePropName(prop.toLowerCase());
            if (Object.prototype.hasOwnProperty.call(declarations, norm)) {
                delete declarations[norm];
            }
            declarations[norm] = val;
        }
    }
    return { declarations, customProps };
}

function parseInlineCss(cssText) {
    if (typeof cssText !== "string") return {};
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
    const { declarations, customProps } = parseDeclarationList(stripped);
    return { ...customProps, ...declarations };
}

function findMatchingBrace(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
        if (str[i] === "{") depth += 1;
        else if (str[i] === "}") {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function parseRulesInto(css, media, state) {
    let i = 0;
    const len = css.length;
    while (i < len) {
        while (i < len && /\s/.test(css[i])) i += 1;
        if (i >= len) break;

        if (css[i] === "@") {
            const braceIdx = css.indexOf("{", i);
            const semiIdx = css.indexOf(";", i);
            if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
                i = semiIdx + 1;
                continue;
            }
            if (braceIdx === -1) break;
            const closeIdx = findMatchingBrace(css, braceIdx);
            if (closeIdx === -1) break;
            const header = css.slice(i, braceIdx).trim();
            const body = css.slice(braceIdx + 1, closeIdx);
            const mediaMatch =
                /^@media\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/i.exec(header);
            if (mediaMatch && media === null) {
                parseRulesInto(body, mediaMatch[1].toLowerCase(), state);
            }
            i = closeIdx + 1;
            continue;
        }

        const braceIdx = css.indexOf("{", i);
        if (braceIdx === -1) break;
        const closeIdx = findMatchingBrace(css, braceIdx);
        if (closeIdx === -1) break;

        const selectorText = css.slice(i, braceIdx).trim();
        const body = css.slice(braceIdx + 1, closeIdx);
        i = closeIdx + 1;

        const { declarations, customProps } = parseDeclarationList(body);
        const hasDecls = Object.keys(declarations).length > 0;
        const hasCustom = Object.keys(customProps).length > 0;
        if (!hasDecls && !hasCustom) continue;

        const selectors = selectorText.split(",");
        for (const rawSel of selectors) {
            const parsed = parseSingleSelector(rawSel);
            if (!parsed) continue;
            if (parsed.isRoot) {
                if (hasCustom) {
                    const bucket =
                        media === "dark"
                            ? state.darkRootVars
                            : media === "light"
                              ? state.lightRootVars
                              : state.rootVars;
                    Object.assign(bucket, customProps);
                }
            } else {
                state.rules.push({
                    ...parsed,
                    media,
                    order: state.nextOrder++,
                    declarations,
                    customProps,
                });
            }
        }
    }
}

function styleSheet(cssText) {
    if (typeof cssText !== "string") {
        throw new TypeError("gui.styleSheet(cssText) requires a string");
    }
    const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
    const parsed = {
        rootVars: {},
        darkRootVars: {},
        lightRootVars: {},
        rules: [],
        nextOrder: 0,
    };
    parseRulesInto(stripped, null, parsed);
    return Object.freeze({
        __isStyleSheet: true,
        rootVars: Object.freeze(parsed.rootVars),
        darkRootVars: Object.freeze(parsed.darkRootVars),
        lightRootVars: Object.freeze(parsed.lightRootVars),
        rules: Object.freeze(parsed.rules),
    });
}

// --- Reactive CSS-in-JS Proxy -----------------------------------------------------------------

function parsePseudoKey(key) {
    if (typeof key !== "string" || !key.startsWith(":")) return null;
    const parts = key
        .slice(1)
        .split(":")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean);
    if (parts.length === 0) return null;
    for (const p of parts) {
        if (!VALID_PSEUDOS.has(p)) return null;
    }
    return parts;
}

function clonePlainStyleObject(src) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const key of Object.keys(src)) {
        const val = src[key];
        if (val === undefined) continue;
        if (key.startsWith(":") && val && typeof val === "object" && !Array.isArray(val)) {
            const nested = {};
            for (const subKey of Object.keys(val)) {
                if (val[subKey] !== undefined) {
                    nested[normalizePropName(subKey)] = val[subKey];
                }
            }
            out[key.toLowerCase()] = nested;
        } else {
            out[normalizePropName(key)] = val;
        }
    }
    return out;
}

function wrapStyleTarget(target, notify) {
    const childProxies = new WeakMap();

    function wrapChild(obj) {
        let p = childProxies.get(obj);
        if (!p) {
            p = new Proxy(obj, {
                get(t, prop) {
                    if (typeof prop === "symbol") return Reflect.get(t, prop);
                    return t[normalizePropName(prop)];
                },
                set(t, prop, value) {
                    if (typeof prop === "symbol") return Reflect.set(t, prop, value);
                    const k = normalizePropName(prop);
                    if (Object.is(t[k], value)) return true;
                    if (k === "background" || k === "backgroundColor") delete t[k];
                    t[k] = value;
                    notify();
                    return true;
                },
                deleteProperty(t, prop) {
                    if (typeof prop === "symbol") return Reflect.deleteProperty(t, prop);
                    const k = normalizePropName(prop);
                    if (!Object.prototype.hasOwnProperty.call(t, k)) return true;
                    delete t[k];
                    notify();
                    return true;
                },
            });
            childProxies.set(obj, p);
        }
        return p;
    }

    return new Proxy(target, {
        get(t, prop) {
            if (prop === REACTIVE_STYLE_SYM) return true;
            if (typeof prop === "symbol") return Reflect.get(t, prop);
            const k = prop.startsWith(":") ? prop.toLowerCase() : normalizePropName(prop);
            const val = t[k];
            if (k.startsWith(":") && val && typeof val === "object" && !Array.isArray(val)) {
                return wrapChild(val);
            }
            return val;
        },
        set(t, prop, value) {
            if (typeof prop === "symbol") return Reflect.set(t, prop, value);
            const k = prop.startsWith(":") ? prop.toLowerCase() : normalizePropName(prop);
            if (k.startsWith(":") && value && typeof value === "object" && !Array.isArray(value)) {
                const nested = {};
                for (const subKey of Object.keys(value)) {
                    if (value[subKey] !== undefined) {
                        nested[normalizePropName(subKey)] = value[subKey];
                    }
                }
                t[k] = nested;
                notify();
                return true;
            }
            if (Object.is(t[k], value)) return true;
            if (k === "background" || k === "backgroundColor") delete t[k];
            t[k] = value;
            notify();
            return true;
        },
        deleteProperty(t, prop) {
            if (typeof prop === "symbol") return Reflect.deleteProperty(t, prop);
            const k = prop.startsWith(":") ? prop.toLowerCase() : normalizePropName(prop);
            if (!Object.prototype.hasOwnProperty.call(t, k)) return true;
            delete t[k];
            notify();
            return true;
        },
    });
}

function isReactiveStyle(value) {
    return Boolean(value && typeof value === "object" && value[REACTIVE_STYLE_SYM] === true);
}

function reactiveStyle(initial = {}) {
    const raw = typeof initial === "string" ? parseInlineCss(initial) : clonePlainStyleObject(initial);
    const subscribers = new Set();
    let scheduled = false;

    function notify() {
        if (scheduled || subscribers.size === 0) return;
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            for (const fn of Array.from(subscribers)) {
                fn();
            }
        });
    }

    const proxy = wrapStyleTarget(raw, notify);
    raw[REACTIVE_META_SYM] = { raw, subscribers };
    return proxy;
}

function subscribeReactiveStyle(proxy, fn) {
    const meta = proxy && proxy[REACTIVE_META_SYM];
    if (!meta) return () => {};
    meta.subscribers.add(fn);
    return () => {
        meta.subscribers.delete(fn);
    };
}

function createOwnedReactiveStyle(initial, onMutate) {
    const raw =
        typeof initial === "string" ? parseInlineCss(initial) : clonePlainStyleObject(initial);
    let scheduled = false;
    function notify() {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            onMutate();
        });
    }
    return { raw, proxy: wrapStyleTarget(raw, notify) };
}

function unwrapStyleRaw(layer) {
    if (!layer) return null;
    if (typeof layer === "string") return parseInlineCss(layer);
    const meta = layer[REACTIVE_META_SYM];
    if (meta) return meta.raw;
    return layer;
}

// --- Cascade & Style Resolution ---------------------------------------------------------------

function matchesPseudoList(pseudos, state) {
    for (const p of pseudos) {
        if (p === "hover" && !state.hover) return false;
        if (p === "active" && !state.active) return false;
        if (p === "checked" && !state.checked) return false;
        if (p === "focus" && !state.focused) return false;
        if (p === "disabled" && !state.disabled) return false;
    }
    return true;
}

function recordDeclaration(declOut, bgOps, key, val) {
    declOut[key] = val;
    if (key === "background" || key === "backgroundColor") {
        bgOps.push({ prop: key, value: val });
    }
}

function applySheets(sheets, ctx, declOut, customOut, stateInfo, bgOps) {
    const matched = [];
    for (let sheetOrder = 0; sheetOrder < sheets.length; sheetOrder++) {
        const sheet = sheets[sheetOrder];
        if (!sheet || !sheet.rules) continue;
        for (const rule of sheet.rules) {
            if (rule.media === "dark" && !ctx.isDark) continue;
            if (rule.media === "light" && ctx.isDark) continue;
            if (rule.id !== null && rule.id !== ctx.name) continue;
            let classesOk = true;
            for (const cls of rule.classes) {
                if (!ctx.classSet.has(cls)) {
                    classesOk = false;
                    break;
                }
            }
            if (!classesOk) continue;
            if (!matchesPseudoList(rule.pseudos, ctx.state)) continue;
            matched.push({ rule, sheetOrder });
        }
    }
    matched.sort(
        (a, b) =>
            a.rule.pseudoRank - b.rule.pseudoRank ||
            a.rule.idCount - b.rule.idCount ||
            a.rule.classCount - b.rule.classCount ||
            a.rule.typeCount - b.rule.typeCount ||
            a.rule.pseudoCount - b.rule.pseudoCount ||
            a.sheetOrder - b.sheetOrder ||
            a.rule.order - b.rule.order,
    );
    for (const { rule } of matched) {
        if (rule.pseudos.includes("focus")) stateInfo.hasExplicitFocusRule = true;
        Object.assign(customOut, rule.customProps);
        for (const key of Object.keys(rule.declarations)) {
            recordDeclaration(declOut, bgOps, key, rule.declarations[key]);
        }
    }
}

function applyStyleObject(obj, state, declOut, customOut, stateInfo, bgOps) {
    const raw = unwrapStyleRaw(obj);
    if (!raw || typeof raw !== "object") return;

    const pseudoBlocks = [];
    for (const key of Object.keys(raw)) {
        const val = raw[key];
        if (val === undefined || val === null) continue;
        if (key.startsWith(":")) {
            if (typeof val === "object" && !Array.isArray(val)) {
                const pseudos = parsePseudoKey(key);
                if (pseudos && matchesPseudoList(pseudos, state)) {
                    pseudoBlocks.push({
                        pseudos,
                        rank: computePseudoRank(pseudos),
                        block: val,
                    });
                }
            }
        } else if (key.startsWith("--")) {
            customOut[key] = String(val);
        } else {
            recordDeclaration(declOut, bgOps, normalizePropName(key), val);
        }
    }

    pseudoBlocks.sort((a, b) => a.rank - b.rank || a.pseudos.length - b.pseudos.length);
    for (const entry of pseudoBlocks) {
        if (entry.pseudos.includes("focus")) stateInfo.hasExplicitFocusRule = true;
        const b = entry.block;
        for (const subKey of Object.keys(b)) {
            const subVal = b[subKey];
            if (subVal === undefined || subVal === null) continue;
            if (subKey.startsWith("--")) {
                customOut[subKey] = String(subVal);
            } else {
                recordDeclaration(declOut, bgOps, normalizePropName(subKey), subVal);
            }
        }
    }
}

function computeSurfaceStyle({ name, className, state, styleLayers, localSheet, theme }) {
    const isDark = Boolean(theme && theme.isDark);
    const classSet = new Set(
        typeof className === "string" ? className.trim().split(/\s+/).filter(Boolean) : [],
    );
    const decls = {};
    const bgOps = [];
    const elementVars = {};
    const stateInfo = { hasExplicitFocusRule: false };

    const ctx = { name: name || "", classSet, state, isDark };

    // 1 & 2. Global theme stylesheets + local per-surface stylesheet sorted globally by
    // (specificity, sheetOrder, ruleOrder).
    const allSheets = [];
    const globalSheets = theme ? theme._sheets : [];
    for (const sheet of globalSheets) {
        if (sheet) allSheets.push(sheet);
    }
    if (localSheet) {
        allSheets.push(localSheet);
    }
    if (allSheets.length > 0) {
        applySheets(allSheets, ctx, decls, elementVars, stateInfo, bgOps);
    }

    // 3. Per-surface style layers (plain, reactive, inline string, or array)
    for (const layer of styleLayers) {
        if (!layer) continue;
        applyStyleObject(layer, state, decls, elementVars, stateInfo, bgOps);
    }

    // Build variable lookup closure (element -> app overrides -> local :root -> global :root -> --sys-*)
    const lookupVar = (varName) => {
        if (Object.prototype.hasOwnProperty.call(elementVars, varName)) {
            return elementVars[varName];
        }
        if (theme && theme._appVars && Object.prototype.hasOwnProperty.call(theme._appVars, varName)) {
            return theme._appVars[varName];
        }
        if (localSheet) {
            const mediaBucket = isDark ? localSheet.darkRootVars : localSheet.lightRootVars;
            if (Object.prototype.hasOwnProperty.call(mediaBucket, varName)) {
                return mediaBucket[varName];
            }
            if (Object.prototype.hasOwnProperty.call(localSheet.rootVars, varName)) {
                return localSheet.rootVars[varName];
            }
        }
        return theme ? theme.getVar(varName) : undefined;
    };

    const getVal = (prop, fallback) => {
        const raw = decls[prop];
        if (raw === undefined || raw === null) {
            return typeof fallback === "string" ? resolveVars(fallback, lookupVar) : fallback;
        }
        return typeof raw === "string" ? resolveVars(raw, lookupVar) : raw;
    };

    // Resolve color first so `currentColor` works everywhere else.
    const fgColor =
        parseColor(getVal("color", "var(--sys-fg)")) || { r: 0, g: 0, b: 0, a: 255 };

    // Background: replay `background` and `backgroundColor` in cascade/declaration order.
    let background = { type: "solid", color: { r: 0, g: 0, b: 0, a: 0 } };
    for (const entry of bgOps) {
        const resolvedVal =
            typeof entry.value === "string" ? resolveVars(entry.value, lookupVar) : entry.value;
        if (entry.prop === "backgroundColor") {
            const bgc = parseColor(resolvedVal, fgColor);
            if (bgc) background = { type: "solid", color: bgc };
        } else {
            const parsedBg = parseBackground(resolvedVal, fgColor);
            if (parsedBg) background = parsedBg;
        }
    }

    // Opacity
    let opacity = Number(getVal("opacity", 1));
    if (!Number.isFinite(opacity)) opacity = 1;
    opacity = Math.max(0, Math.min(1, opacity));

    // Border
    let border = { width: 0, style: "none", color: null };
    if (decls.border !== undefined) {
        border = parseBorderShorthand(getVal("border"), fgColor) || border;
    }
    if (decls.borderWidth !== undefined) {
        border.width = Math.max(0, parseLength(getVal("borderWidth")) || 0);
        if (border.width > 0 && border.style === "none") border.style = "solid";
    }
    if (decls.borderStyle !== undefined) {
        const st = String(getVal("borderStyle")).trim().toLowerCase();
        if (BORDER_STYLES.has(st)) border.style = st;
    }
    if (decls.borderColor !== undefined) {
        const bc = parseColor(getVal("borderColor"), fgColor);
        if (bc) border.color = bc;
    }
    if (border.width > 0 && border.style !== "none" && !border.color) {
        border.color = { ...fgColor };
    }

    // Outline
    let outline = { width: 0, style: "none", color: null, offset: 2 };
    if (decls.outline !== undefined) {
        const parsedOut = parseBorderShorthand(getVal("outline"), fgColor);
        if (parsedOut) {
            outline.width = parsedOut.width;
            outline.style = parsedOut.style;
            outline.color = parsedOut.color;
        }
    }
    if (decls.outlineWidth !== undefined) {
        outline.width = Math.max(0, parseLength(getVal("outlineWidth")) || 0);
        if (outline.width > 0 && outline.style === "none") outline.style = "solid";
    }
    if (decls.outlineStyle !== undefined) {
        const st = String(getVal("outlineStyle")).trim().toLowerCase();
        if (BORDER_STYLES.has(st)) outline.style = st;
    }
    if (decls.outlineColor !== undefined) {
        const oc = parseColor(getVal("outlineColor"), fgColor);
        if (oc) outline.color = oc;
    }
    if (decls.outlineOffset !== undefined) {
        const off = parseLength(getVal("outlineOffset"));
        if (off !== null) outline.offset = off;
    }
    if (outline.style !== "none" && outline.width === 0 && decls.outlineWidth === undefined) {
        outline.width = 1;
    }
    if (outline.width > 0 && outline.style !== "none" && !outline.color) {
        outline.color = { ...fgColor };
    }

    // Padding
    const pad = parsePadding(getVal("padding", 0));
    if (decls.paddingTop !== undefined) pad[0] = Math.max(0, parseLength(getVal("paddingTop")) || 0);
    if (decls.paddingRight !== undefined) pad[1] = Math.max(0, parseLength(getVal("paddingRight")) || 0);
    if (decls.paddingBottom !== undefined) pad[2] = Math.max(0, parseLength(getVal("paddingBottom")) || 0);
    if (decls.paddingLeft !== undefined) pad[3] = Math.max(0, parseLength(getVal("paddingLeft")) || 0);

    // Sizing
    const width = decls.width !== undefined ? parseLength(getVal("width")) : null;
    const height = decls.height !== undefined ? parseLength(getVal("height")) : null;
    const minWidth = Math.max(0, parseLength(getVal("minWidth", 0)) || 0);
    const minHeight = Math.max(0, parseLength(getVal("minHeight", 0)) || 0);

    // Font
    const fontFamily = getVal("fontFamily", "var(--sys-font-family)");
    const fontSize = Math.max(6, parseLength(getVal("fontSize", "var(--sys-font-size)")) || 13);
    const fontWeight = getVal("fontWeight", "normal");
    const fontStyle = getVal("fontStyle", "normal");
    const font = buildIupFont({ fontFamily, fontSize, fontWeight, fontStyle });

    // Content layout
    const flexDirection = String(getVal("flexDirection", "row")).trim().toLowerCase();
    const justifyContent = String(getVal("justifyContent", "center")).trim().toLowerCase();
    const alignItems = String(getVal("alignItems", "center")).trim().toLowerCase();
    const textAlign = String(getVal("textAlign", "center")).trim().toLowerCase();
    const gap = Math.max(0, parseLength(getVal("gap", 6)) || 0);

    // Border radius (kept raw so percentages resolve against actual (w, h) at paint time)
    const borderRadiusRaw = getVal("borderRadius", 0);

    // Cursor
    const cursorCss = String(getVal("cursor", "default")).trim().toLowerCase();
    const cursor = mapCursor(cursorCss);

    return {
        color: fgColor,
        background,
        opacity,
        border,
        outline,
        padding: pad,
        width,
        height,
        minWidth,
        minHeight,
        fontFamily,
        fontSize,
        fontWeight,
        fontStyle,
        font,
        flexDirection,
        justifyContent,
        alignItems,
        textAlign,
        gap,
        borderRadiusRaw,
        cursorCss,
        cursor,
        hasExplicitFocusRule: stateInfo.hasExplicitFocusRule,
    };
}

module.exports = {
    REACTIVE_STYLE_SYM,
    parseColor,
    formatIupColor,
    formatCssColor,
    relativeLuminance,
    contrastColor,
    mixColors,
    shadeColor,
    withAlpha,
    normalizePropName,
    parseLength,
    parseRadius,
    parsePadding,
    parseBackground,
    parseBorderShorthand,
    mapCursor,
    unmapCursor,
    buildIupFont,
    resolveVars,
    parseInlineCss,
    styleSheet,
    isReactiveStyle,
    reactiveStyle,
    subscribeReactiveStyle,
    createOwnedReactiveStyle,
    computeSurfaceStyle,
};
