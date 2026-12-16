"use strict";

// Element wrapper, strict typed properties, attribute bridge, and Tier-1 widgets (ADR-0017).

const { constants, symbols } = require("./binding");
const {
    Align,
    Expand,
    Resize,
    Orientation,
    DialOrientation,
    ExpanderState,
    BarPosition,
    Direction,
    SelectionMode,
    Placement,
    DialogType,
    MessageType,
    MessageButtons,
    isMessage,
    encodeAttribute,
    decodeAttribute,
} = require("./enums");
const {
    state,
    handleKey,
    open,
    registerDefaultClose,
    registerDefaultAppearance,
    attachEvent,
    detachEvent,
    forgetElement,
    addTeardownHook,
    addOpenHook,
} = require("./events");

const IS_DARWIN = process.platform === "darwin";

// Strict whitelist of typed properties exposed on Element proxies.
// Unknown property writes throw TypeError; use el.set(attr, value) for raw IUP attributes.
const TYPED_PROPS = {
    // String / numeric attributes
    name: { attr: "NAME" },
    title: { attr: "TITLE" },
    text: { attr: "TITLE" },
    value: { attr: "VALUE" },
    size: { attr: "RASTERSIZE" },
    rastersize: { attr: "RASTERSIZE" },
    minSize: { attr: "MINSIZE" },
    maxSize: { attr: "MAXSIZE" },
    font: { attr: "FONT" },
    gap: { attr: "GAP" },
    margin: { attr: "MARGIN" },
    tip: { attr: "TIP" },
    tabTitle: { attr: "TABTITLE" },
    placeholder: { attr: "CUEBANNER" },
    position: { attr: "SCREENPOSITION" },
    directory: { attr: "DIRECTORY" },
    filter: { attr: "FILTER" },
    min: { attr: "MIN" },
    max: { attr: "MAX" },
    step: { attr: "STEP" },
    columns: { attr: "NUMDIV" },
    numdiv: { attr: "NUMDIV" },
    gapcol: { attr: "GAPCOL" },
    gaplin: { attr: "GAPLIN" },
    visibleColumns: { attr: "VISIBLECOLUMNS" },
    visibleLines: { attr: "VISIBLELINES" },
    padding: { attr: "PADDING" },
    message: { attr: "VALUE" },
    valuePos: { attr: "VALUEPOS" },
    barSize: { attr: "BARSIZE" },
    color: { attr: "COLOR" },
    bgColor: { attr: "BGCOLOR" },
    fgColor: { attr: "FGCOLOR" },
    backColor: { attr: "BACKCOLOR" },
    offsetX: { attr: "OFFSETX" },
    offsetY: { attr: "OFFSETY" },
    gapHoriz: { attr: "GAPHORIZ" },
    gapVert: { attr: "GAPVERT" },
    url: { attr: "URL" },
    minDate: { attr: "MINDATE" },
    maxDate: { attr: "MAXDATE" },
    order: { attr: "ORDER" },
    separator: { attr: "SEPARATOR" },
    numlin: { attr: "NUMLIN" },
    numcol: { attr: "NUMCOL" },
    density: { attr: "DENSITY" },
    rgb: { attr: "RGB" },
    hsi: { attr: "HSI" },
    numCells: { attr: "NUM_CELLS" },
    numParts: { attr: "NUM_PARTS" },
    alpha: { attr: "ALPHA" },
    valueHex: { attr: "VALUEHEX" },
    previewText: { attr: "PREVIEWTEXT" },
    description: { attr: "DESCRIPTION" },
    totalCount: { attr: "TOTALCOUNT" },
    count: { attr: "COUNT" },
    percent: { attr: "PERCENT" },
    body: { attr: "BODY" },
    icon: { attr: "ICON" },
    timeout: { attr: "TIMEOUT" },
    cx: { attr: "CX" },
    cy: { attr: "CY" },

    // Validated enum attributes
    align: { attr: "ALIGNMENT" },
    expand: { attr: "EXPAND" },
    orientation: { attr: "ORIENTATION" },
    buttons: { attr: "BUTTONS" },
    dialogType: { attr: "DIALOGTYPE" },
    type: { attr: "DIALOGTYPE" },
    state: { attr: "STATE" },
    barPosition: { attr: "BARPOSITION" },
    direction: { attr: "DIRECTION" },
    selectionMode: { attr: "SELECTIONMODE" },
    placement: { attr: "PLACEMENT" },

    // Boolean attributes (read as boolean, write as boolean)
    visible: { attr: "VISIBLE", bool: true },
    active: { attr: "ACTIVE", bool: true },
    resizable: { attr: "RESIZE", bool: true, enumBool: true },
    shrink: { attr: "SHRINK", bool: true },
    topmost: { attr: "TOPMOST", bool: true },
    readonly: { attr: "READONLY", bool: true },
    password: { attr: "PASSWORD", bool: true },
    multiline: { attr: "MULTILINE", bool: true },
    homogeneous: { attr: "HOMOGENEOUS", bool: true },
    dropdown: { attr: "DROPDOWN", bool: true },
    multiple: { attr: "MULTIPLE", bool: true },
    marquee: { attr: "MARQUEE", bool: true },
    run: { attr: "RUN", bool: true },
    checked: { attr: "VALUE", onOff: true },
    border: { attr: "BORDER", bool: true },
    showGrip: { attr: "SHOWGRIP", bool: true },
    restoreWhenClosed: { attr: "RESTOREWHENCLOSED", bool: true },
    arrow: { attr: "ARROW", bool: true },
    autoHide: { attr: "AUTOHIDE", bool: true },
    weekNumbers: { attr: "WEEKNUMBERS", bool: true },
    addExpanded: { attr: "ADDEXPANDED", bool: true },
    showRename: { attr: "SHOWRENAME", bool: true },
    showToggle: { attr: "SHOWTOGGLE", bool: true },
    showClose: { attr: "SHOWCLOSE", bool: true },
    showCloseOnHover: { attr: "SHOWCLOSEONHOVER", bool: true },
    formatting: { attr: "FORMATTING", bool: true },
    wordWrap: { attr: "WORDWRAP", bool: true },
    showGrid: { attr: "SHOWGRID", bool: true },
    editable: { attr: "EDITABLE", bool: true },
    sortable: { attr: "SORTABLE", bool: true },
    alternateRows: { attr: "ALTERNATEROWS", bool: true },
    stretchLast: { attr: "STRETCHLAST", bool: true },
    flat: { attr: "FLAT", bool: true },
    squared: { attr: "SQUARED", bool: true },
    showSecondary: { attr: "SHOW_SECONDARY", bool: true },
    showAlpha: { attr: "SHOWALPHA", bool: true },
    showColorTable: { attr: "SHOWCOLORTABLE", bool: true },
    silent: { attr: "SILENT", bool: true },
    textAvailable: { attr: "TEXTAVAILABLE", bool: true },
};

function resolveTypedAttr(el, key, spec) {
    if (
        key === "margin" &&
        (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid" || el.kind === "multiBox")
    ) {
        return "NMARGIN";
    }
    if (key === "gap" && (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid")) {
        return "NGAP";
    }
    if (key === "gapHoriz" && el.kind === "multiBox") {
        return "NGAPHORIZ";
    }
    if (key === "gapVert" && el.kind === "multiBox") {
        return "NGAPVERT";
    }
    if (key === "multiple" && el.kind === "fileDialog") {
        return "MULTIPLEFILES";
    }
    return spec.attr;
}

function setAttribute(el, name, value) {
    const attribute = String(name).toUpperCase();
    if (value === null || value === undefined) {
        symbols.IupStoreAttribute(el.handle, attribute, null);
        if (el.kind === "dialog") {
            if (attribute === "MINSIZE") {
                el.explicitMinSize = null;
                symbols.IupStoreAttribute(el.handle, "_ONDE_EXPLICIT_MINSIZE", null);
            } else if (attribute === "MAXSIZE") {
                el.explicitMaxSize = null;
            } else if (attribute === "SHRINK") {
                el.allowShrink = false;
            }
        }
        if (
            IS_DARWIN &&
            (attribute === "FONT" || attribute === "ALIGNMENT" || attribute === "FGCOLOR")
        ) {
            el.styles.delete(attribute);
        }
        return;
    }
    const encoded = encodeAttribute(attribute, value, el.kind);
    symbols.IupStoreAttribute(el.handle, attribute, encoded);

    if (el.kind === "dialog" && attribute === "MINSIZE") {
        el.explicitMinSize = parseWxH(encoded);
        symbols.IupStoreAttribute(
            el.handle,
            "_ONDE_EXPLICIT_MINSIZE",
            el.explicitMinSize ? `${el.explicitMinSize[0]}x${el.explicitMinSize[1]}` : "1x1",
        );
    }
    if (el.kind === "dialog" && attribute === "MAXSIZE") {
        el.explicitMaxSize = encoded;
    }
    if (el.kind === "dialog" && attribute === "SHRINK") {
        el.allowShrink = encoded === "YES";
    }

    if (IS_DARWIN) {
        if (attribute === "FONT" || attribute === "ALIGNMENT" || attribute === "FGCOLOR") {
            el.styles.set(attribute, encoded);
        }
        // IUP's Cocoa label driver resets attributed string styling on TITLE updates;
        // clearing then re-applying cached FONT/ALIGNMENT/FGCOLOR preserves the style.
        if (attribute === "TITLE" && el.kind === "label") {
            for (const style of ["FONT", "ALIGNMENT", "FGCOLOR"]) {
                const saved = el.styles.get(style);
                if (saved === undefined) continue;
                symbols.IupStoreAttribute(el.handle, style, null);
                symbols.IupStoreAttribute(el.handle, style, saved);
            }
        }
    }
}

function getAttribute(el, name) {
    const attribute = String(name).toUpperCase();
    const raw = symbols.IupGetAttribute(el.handle, attribute);
    if (raw === null) return undefined;
    return decodeAttribute(attribute, raw, el.kind);
}

function parseWxH(value) {
    if (typeof value !== "string") return null;
    const match = /^(\d+)x(\d+)$/i.exec(value.trim());
    if (!match) return null;
    return [Number(match[1]), Number(match[2])];
}

// Enforce a native OS minimum window size at least as large as the dialog's child natural size
// plus window decorations so drag-resizing cannot clip widgets (unless `shrink: true`).
function applyAutoMinSize(el) {
    if (!el || el.destroyed || el.kind !== "dialog" || el.allowShrink) return;
    const child = symbols.IupGetChild(el.handle, 0);
    if (!child) return;

    const childNat = parseWxH(symbols.IupGetAttribute(child, "NATURALSIZE"));
    const raster = parseWxH(symbols.IupGetAttribute(el.handle, "RASTERSIZE"));
    const client = parseWxH(symbols.IupGetAttribute(el.handle, "CLIENTSIZE"));
    if (!childNat || !raster || !client) return;

    const decorW = Math.max(0, raster[0] - client[0]);
    const decorH = Math.max(0, raster[1] - client[1]);
    let minW = Math.max(1, childNat[0] + decorW);
    let minH = Math.max(1, childNat[1] + decorH);

    if (el.explicitMinSize) {
        minW = Math.max(minW, el.explicitMinSize[0]);
        minH = Math.max(minH, el.explicitMinSize[1]);
        symbols.IupStoreAttribute(
            el.handle,
            "_ONDE_EXPLICIT_MINSIZE",
            `${el.explicitMinSize[0]}x${el.explicitMinSize[1]}`,
        );
    } else {
        symbols.IupStoreAttribute(el.handle, "_ONDE_EXPLICIT_MINSIZE", "1x1");
    }

    const next = `${minW}x${minH}`;
    // Always call IupStoreAttribute unconditionally: IUP's Cocoa LayoutUpdateMethod resets
    // [NSWindow setContentMinSize:] to 1x1 on every IupRefresh(), so skipping identical values
    // would leave the NSWindow unconstrained.
    symbols.IupStoreAttribute(el.handle, "MINSIZE", next);
    if (el.explicitMaxSize) {
        symbols.IupStoreAttribute(el.handle, "MAXSIZE", el.explicitMaxSize);
    }

    // If the dialog is currently smaller than its computed minimum size (e.g. initial `size` was
    // smaller than content, or dynamic content grew), grow it immediately rather than staying
    // clipped until the user's first resize drag.
    if (raster[0] < minW || raster[1] < minH) {
        const targetW = Math.max(raster[0], minW);
        const targetH = Math.max(raster[1], minH);
        symbols.IupStoreAttribute(el.handle, "RASTERSIZE", `${targetW}x${targetH}`);
        symbols.IupRefresh(el.handle);
        // Clear USERSIZE again so shrinking later reflows down to MINSIZE, and re-apply
        // MINSIZE/MAXSIZE because IupRefresh resets [NSWindow setContentMinSize:] on Cocoa.
        symbols.IupStoreAttribute(el.handle, "USERSIZE", null);
        symbols.IupStoreAttribute(el.handle, "MINSIZE", next);
        if (el.explicitMaxSize) {
            symbols.IupStoreAttribute(el.handle, "MAXSIZE", el.explicitMaxSize);
        }
    }
}

function setTypedProperty(el, key, value) {
    if (/^on[A-Z]/.test(key)) {
        attachEvent(el, key, value);
        return;
    }
    if (key === "items" && el.kind === "list") {
        setListItems(el, value);
        return;
    }
    if (key === "headers" && el.kind === "table") {
        setTableHeaders(el, value);
        return;
    }
    if (key === "rows" && el.kind === "table") {
        setTableRows(el, value);
        return;
    }
    if (key === "text" && el.kind === "clipboard") {
        setAttribute(el, "TEXT", value);
        return;
    }
    if (key === "menu" && (el.kind === "dialog" || el.kind === "tray")) {
        if (value === null || value === undefined) {
            symbols.IupSetAttributeHandle(el.handle, "MENU", null);
        } else {
            const menuEl = ensureElement(value, `${el.kind} menu`);
            symbols.IupSetAttributeHandle(el.handle, "MENU", menuEl.handle);
        }
        return;
    }
    if (key === "anchor" && el.kind === "popover") {
        if (value === null || value === undefined) {
            symbols.IupSetAttributeHandle(el.handle, "ANCHOR", null);
        } else {
            const anchorEl = ensureElement(value, "popover anchor");
            symbols.IupSetAttributeHandle(el.handle, "ANCHOR", anchorEl.handle);
        }
        return;
    }

    const spec = TYPED_PROPS[key];
    if (!spec) {
        throw new TypeError(
            `Unknown property "${key}" on ${el.kind}; use el.set(attr, value) for raw IUP attributes`,
        );
    }

    const attr = resolveTypedAttr(el, key, spec);

    if (spec.onOff) {
        if (value === null || value === undefined) {
            setAttribute(el, attr, null);
            return;
        }
        if (typeof value !== "boolean") {
            throw new TypeError(`${key} expects a boolean, got ${typeof value}`);
        }
        setAttribute(el, attr, value ? "ON" : "OFF");
        return;
    }
    if (spec.enumBool) {
        if (typeof value === "boolean") {
            setAttribute(el, attr, value ? Resize.Yes : Resize.No);
        } else {
            setAttribute(el, attr, value);
        }
        return;
    }
    if (spec.bool) {
        if (value === null || value === undefined) {
            setAttribute(el, attr, null);
            if (key === "shrink" && el.kind === "dialog") {
                applyAutoMinSize(el);
            }
            return;
        }
        if (typeof value !== "boolean") {
            throw new TypeError(`${key} expects a boolean, got ${typeof value}`);
        }
        if (key === "shrink" && el.kind === "dialog") {
            el.allowShrink = value;
        }
        setAttribute(el, attr, value);
        if (key === "shrink" && el.kind === "dialog" && !value) {
            applyAutoMinSize(el);
        }
        return;
    }
    if (key === "value" && el.kind === "text") {
        // Guard against resetting the caret when text value is already identical.
        const nextStr = value === null || value === undefined ? "" : String(value);
        if (getAttribute(el, "VALUE") === nextStr) return;
    }
    if (key === "rgb" && el.kind === "colorBrowser") {
        // Avoid redundant HSI wheel re-rendering when MVU echoes back the current RGB value.
        const nextStr = value === null || value === undefined ? "" : String(value);
        if (getAttribute(el, "RGB") === nextStr) return;
    }

    if (key === "minSize" && el.kind === "dialog") {
        el.explicitMinSize = value === null || value === undefined ? null : parseWxH(String(value));
    }
    if (key === "maxSize" && el.kind === "dialog") {
        el.explicitMaxSize = value === null || value === undefined ? null : String(value);
    }

    setAttribute(el, attr, value);
    if ((key === "minSize" || key === "maxSize") && el.kind === "dialog") {
        applyAutoMinSize(el);
    }
}

function getTypedProperty(el, key) {
    if (key === "text" && el.kind === "clipboard") {
        return getAttribute(el, "TEXT");
    }
    const spec = TYPED_PROPS[key];
    if (!spec) return undefined;
    const attr = resolveTypedAttr(el, key, spec);
    const val = getAttribute(el, attr);
    if (spec.onOff) return val === "ON";
    if (spec.enumBool) return val === Resize.Yes;
    if (spec.bool) return val === "YES";
    return val;
}

function setTableHeaders(el, headers) {
    if (!Array.isArray(headers)) {
        throw new TypeError("table headers must be an array");
    }
    symbols.IupStoreAttribute(el.handle, "NUMCOL", String(headers.length));
    for (let c = 0; c < headers.length; c++) {
        symbols.IupSetStrAttributeId(el.handle, "TITLE", c + 1, String(headers[c]));
    }
}

function setTableRows(el, rows) {
    if (!Array.isArray(rows)) {
        throw new TypeError("table rows must be an array of row arrays");
    }
    let maxCols = Number(symbols.IupGetAttribute(el.handle, "NUMCOL") || 0);
    for (const row of rows) {
        if (Array.isArray(row) && row.length > maxCols) maxCols = row.length;
    }
    if (maxCols > 0) {
        symbols.IupStoreAttribute(el.handle, "NUMCOL", String(maxCols));
    }
    symbols.IupStoreAttribute(el.handle, "NUMLIN", String(rows.length));
    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        if (!Array.isArray(row)) continue;
        for (let c = 0; c < row.length; c++) {
            const cell = row[c];
            symbols.IupSetStrAttributeId2(
                el.handle,
                "IDVALUE",
                r + 1,
                c + 1,
                cell === null || cell === undefined ? "" : String(cell),
            );
        }
    }
}

function setListItems(el, items) {
    if (!Array.isArray(items)) {
        throw new TypeError("list items must be an array");
    }
    // Clear existing items, then write 1-based entries.
    symbols.IupStoreAttribute(el.handle, "REMOVEITEM", "ALL");
    for (let i = 0; i < items.length; i++) {
        symbols.IupSetStrAttributeId(el.handle, "", i + 1, String(items[i]));
    }
}

function collectSubtreeHandles(rootHandle, out, visited) {
    if (!rootHandle) return;
    const key = handleKey(rootHandle);
    if (!key || visited.has(key)) return;
    visited.add(key);

    const wrapped = state.byHandle.get(key);
    if (wrapped && wrapped.kind === "dialog") {
        const menuHandle = symbols.IupGetAttributeHandle(rootHandle, "MENU");
        if (menuHandle && state.byHandle.has(handleKey(menuHandle))) {
            collectSubtreeHandles(menuHandle, out, visited);
        }
    }

    for (let i = 0; ; i++) {
        const child = symbols.IupGetChild(rootHandle, i);
        if (!child) break;
        collectSubtreeHandles(child, out, visited);
    }
    out.push(rootHandle);
}

function teardownElementJs(raw) {
    if (!raw || raw.destroyed) return;
    raw.destroyed = true;
    for (let i = raw._destroyHooks.length - 1; i >= 0; i--) {
        try {
            raw._destroyHooks[i]();
        } catch {
            // Isolate hook cleanup errors.
        }
    }
    raw._destroyHooks.length = 0;
    forgetElement(raw);
    const key = handleKey(raw.handle);
    const mapped = state.byHandle.get(key);
    state.byHandle.delete(key);
    if (mapped) state.dialogs.delete(mapped);
    state.dialogs.delete(raw);
}

class Element {
    constructor(handle, kind) {
        this.handle = handle;
        this.kind = kind;
        this.destroyed = false;
        this.closureIds = new Map(); // IUP callback name -> minted negative id
        this.styles = new Map();
        this._raw = this;
        this._destroyHooks = [];
        this.explicitMinSize = null;
        this.explicitMaxSize = null;
        this.allowShrink = false;
        this._popupGuard = false;
        this._popupGuardTimer = null;
        this._pendingDestroy = false;
    }

    set(name, value) {
        setAttribute(this, name, value);
        return this;
    }

    get(name) {
        return getAttribute(this, name);
    }

    setId(name, id, value) {
        symbols.IupSetStrAttributeId(
            this.handle,
            String(name).toUpperCase(),
            id,
            value === null || value === undefined ? null : String(value),
        );
        return this;
    }

    getId(name, id) {
        const raw = symbols.IupGetAttributeId(this.handle, String(name).toUpperCase(), id);
        return raw === null ? undefined : raw;
    }

    setId2(name, row, col, value) {
        symbols.IupSetStrAttributeId2(
            this.handle,
            String(name).toUpperCase(),
            row,
            col,
            value === null || value === undefined ? null : String(value),
        );
        return this;
    }

    getId2(name, row, col) {
        const raw = symbols.IupGetAttributeId2(this.handle, String(name).toUpperCase(), row, col);
        return raw === null ? undefined : raw;
    }

    on(event, handler) {
        attachEvent(this, event, handler);
        return this;
    }

    off(event) {
        detachEvent(this, event);
        return this;
    }

    append(child) {
        const target = unwrapElement(child, "append(child)");
        symbols.IupAppend(this.handle, target.handle);
        return this;
    }

    insert(refChild, child) {
        const target = unwrapElement(child, "insert(refChild, child)");
        const refHandle = refChild ? unwrapElement(refChild, "insert refChild").handle : null;
        symbols.IupInsert(this.handle, refHandle, target.handle);
        return this;
    }

    detach() {
        symbols.IupDetach(this.handle);
        return this;
    }

    map() {
        return symbols.IupMap(this.handle);
    }

    refresh() {
        symbols.IupRefresh(this.handle);
        if (this.kind === "dialog") applyAutoMinSize(this);
        return this;
    }

    focus() {
        open();
        if (!this.destroyed) {
            symbols.IupSetFocus(this.handle);
        }
        return this;
    }

    show() {
        symbols.IupShow(this.handle);
        if (this.kind === "dialog") {
            // Clear USERSIZE after opening at the requested initial size so shrinking the window
            // reflows its child container down to MINSIZE instead of clipping at the initial size.
            symbols.IupStoreAttribute(this.handle, "USERSIZE", null);
            applyAutoMinSize(this);
        }
        return this;
    }

    showXY(x = constants.IUP_CENTER, y = constants.IUP_CENTER) {
        symbols.IupShowXY(this.handle, x, y);
        if (this.kind === "dialog") {
            symbols.IupStoreAttribute(this.handle, "USERSIZE", null);
            applyAutoMinSize(this);
        }
        return this;
    }

    popup(x = constants.IUP_CENTER, y = constants.IUP_CENTER) {
        const result = symbols.IupPopup(this.handle, x, y);
        if (this.kind === "menu" && !this.destroyed) {
            // Native callbacks are queued by the shim and drained after this
            // JavaScript turn. Keep popup-menu items and their closures alive
            // for that drain even if the caller destroys the menu immediately.
            this._popupGuard = true;
            if (this._popupGuardTimer !== null) clearTimeout(this._popupGuardTimer);
            this._popupGuardTimer = setTimeout(() => {
                this._popupGuardTimer = null;
                this._popupGuard = false;
                if (this._pendingDestroy) {
                    this._pendingDestroy = false;
                    this.destroy();
                }
            }, 0);
        }
        return result;
    }

    hide() {
        symbols.IupHide(this.handle);
        return this;
    }

    destroy() {
        if (this.destroyed) return;
        if (this.kind === "menu" && this._popupGuard) {
            // Let queued menu-item ACTION callbacks drain before removing item
            // closures and destroying the native menu subtree.
            this._pendingDestroy = true;
            return;
        }
        // Walk all native descendants bottom-up BEFORE IupDestroy frees their handles,
        // running full JS teardown on every wrapped Element to prevent UAF and listener leaks.
        const handles = [];
        const visited = new Set();
        collectSubtreeHandles(this.handle, handles, visited);

        for (const h of handles) {
            const key = handleKey(h);
            const wrapped = state.byHandle.get(key);
            if (wrapped && wrapped._raw) {
                teardownElementJs(wrapped._raw);
            } else if (h !== this.handle) {
                symbols.gui_forget(h);
            }
        }
        teardownElementJs(this);
        symbols.IupDestroy(this.handle);
    }

    [Symbol.dispose]() {
        this.destroy();
    }
}

function wrapElement(handle, kind) {
    if (handle === null) {
        throw new Error(`IUP returned NULL while creating a ${kind}`);
    }
    const el = new Element(handle, kind);
    const wrapped = new Proxy(el, {
        get(target, key) {
            if (typeof key === "symbol" || key in target) {
                return Reflect.get(target, key);
            }
            return getTypedProperty(target, key);
        },
        set(target, key, value) {
            if (typeof key === "symbol" || Object.prototype.hasOwnProperty.call(target, key)) {
                return Reflect.set(target, key, value);
            }
            if (
                /^on[A-Z]/.test(key) &&
                (typeof value === "function" || isMessage(value) || value === null)
            ) {
                attachEvent(target, key, value);
                return true;
            }
            setTypedProperty(target, key, value);
            return true;
        },
    });
    state.byHandle.set(handleKey(handle), wrapped);
    return wrapped;
}

function unwrapElement(value, label) {
    if (value instanceof Element) return value;
    if (value && typeof value === "object" && value.element instanceof Element) {
        return value.element;
    }
    throw new TypeError(`${label} must be a GUI element`);
}

function ensureElement(value, label) {
    return unwrapElement(value, label);
}

function createContainerHandle(ctor, children, constructorName) {
    const list = children || [];
    if (!Array.isArray(list)) {
        throw new TypeError(`${constructorName} requires an array of child elements`);
    }
    const handles = [];
    for (const child of list) {
        handles.push(unwrapElement(child, `${constructorName} children`).handle);
    }
    const container = ctor(null);
    if (container === null) return null;
    for (const ch of handles) {
        symbols.IupAppend(container, ch);
    }
    return container;
}

function applyCommonOptions(el, opts) {
    if (!opts) return;
    if (opts.name !== undefined) setTypedProperty(el, "name", opts.name);
    if (opts.font !== undefined) setTypedProperty(el, "font", opts.font);
    if (opts.size !== undefined) setTypedProperty(el, "size", opts.size);
    if (opts.rastersize !== undefined) setTypedProperty(el, "rastersize", opts.rastersize);
    if (opts.minSize !== undefined) setTypedProperty(el, "minSize", opts.minSize);
    if (opts.maxSize !== undefined) setTypedProperty(el, "maxSize", opts.maxSize);
    if (opts.expand !== undefined) setTypedProperty(el, "expand", opts.expand);
    if (opts.align !== undefined) setTypedProperty(el, "align", opts.align);
    if (opts.visible !== undefined) setTypedProperty(el, "visible", opts.visible);
    if (opts.active !== undefined) setTypedProperty(el, "active", opts.active);
    if (opts.fgColor !== undefined) setTypedProperty(el, "fgColor", opts.fgColor);
    if (opts.bgColor !== undefined) setTypedProperty(el, "bgColor", opts.bgColor);
    if (opts.tip !== undefined) setTypedProperty(el, "tip", opts.tip);
    if (opts.tabTitle !== undefined) setTypedProperty(el, "tabTitle", opts.tabTitle);
    if (opts.cx !== undefined) setTypedProperty(el, "cx", opts.cx);
    if (opts.cy !== undefined) setTypedProperty(el, "cy", opts.cy);
    if (opts.onKey !== undefined) attachEvent(el, "key", opts.onKey);
}

function applyBoxOptions(el, opts) {
    if (!opts) return;
    applyCommonOptions(el, opts);
    if (opts.gap !== undefined) setTypedProperty(el, "gap", opts.gap);
    if (opts.margin !== undefined) setTypedProperty(el, "margin", opts.margin);
    if (opts.homogeneous !== undefined) setTypedProperty(el, "homogeneous", opts.homogeneous);
}

// --- Containers & layout ---

function vbox(children, options) {
    open();
    const el = wrapElement(createContainerHandle(symbols.IupVbox, children, "vbox"), "vbox");
    applyBoxOptions(el, options);
    return el;
}

function hbox(children, options) {
    open();
    const el = wrapElement(createContainerHandle(symbols.IupHbox, children, "hbox"), "hbox");
    applyBoxOptions(el, options);
    return el;
}

function grid(children, options) {
    open();
    const opts = options || {};
    const el = wrapElement(createContainerHandle(symbols.IupGridBox, children, "grid"), "grid");
    applyBoxOptions(el, opts);
    if (opts.numdiv !== undefined) setTypedProperty(el, "numdiv", opts.numdiv);
    if (opts.columns !== undefined) setTypedProperty(el, "columns", opts.columns);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.gapcol !== undefined) setTypedProperty(el, "gapcol", opts.gapcol);
    if (opts.gaplin !== undefined) setTypedProperty(el, "gaplin", opts.gaplin);
    return el;
}

function dialog(options) {
    open();
    const opts = options || {};
    let childHandle = null;
    if (Array.isArray(opts.children)) {
        childHandle =
            opts.children.length === 0
                ? null
                : opts.children.length === 1
                  ? unwrapElement(opts.children[0], "dialog child").handle
                  : vbox(opts.children).handle;
    } else if (opts.children) {
        childHandle = unwrapElement(opts.children, "dialog children").handle;
    } else if (opts.child) {
        childHandle = unwrapElement(opts.child, "dialog child").handle;
    }
    const el = wrapElement(symbols.IupDialog(childHandle), "dialog");
    applyCommonOptions(el, opts);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.position !== undefined) setTypedProperty(el, "position", opts.position);
    if (opts.margin !== undefined) setTypedProperty(el, "margin", opts.margin);
    if (opts.resizable !== undefined) setTypedProperty(el, "resizable", opts.resizable);
    if (opts.shrink !== undefined) setTypedProperty(el, "shrink", opts.shrink);
    if (opts.minSize !== undefined) setTypedProperty(el, "minSize", opts.minSize);
    if (opts.maxSize !== undefined) setTypedProperty(el, "maxSize", opts.maxSize);
    if (opts.topmost !== undefined) setTypedProperty(el, "topmost", opts.topmost);
    if (opts.menu !== undefined) setTypedProperty(el, "menu", opts.menu);
    registerDefaultClose(el);
    registerDefaultAppearance(el);
    if (opts.onClose !== undefined) attachEvent(el, "close", opts.onClose);
    if (opts.onResize !== undefined) attachEvent(el, "resize", opts.onResize);
    if (opts.onShow !== undefined) attachEvent(el, "show", opts.onShow);
    if (opts.onAppearanceChange !== undefined) {
        attachEvent(el, "appearancechange", opts.onAppearanceChange);
    }
    state.dialogs.add(el);
    return el;
}

function frame(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "frame child").handle : null;
    const el = wrapElement(symbols.IupFrame(childHandle), "frame");
    applyCommonOptions(el, opts);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.margin !== undefined) setTypedProperty(el, "margin", opts.margin);
    return el;
}

function scroll(child, options) {
    open();
    const childHandle = child ? unwrapElement(child, "scroll child").handle : null;
    const el = wrapElement(symbols.IupScrollBox(childHandle), "scroll");
    applyCommonOptions(el, options);
    return el;
}

function tabs(children, options) {
    open();
    const opts = options || {};
    const el = wrapElement(createContainerHandle(symbols.IupTabs, children, "tabs"), "tabs");
    applyCommonOptions(el, opts);
    if (opts.valuePos !== undefined) setTypedProperty(el, "valuePos", opts.valuePos);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    if (opts.showClose !== undefined) setTypedProperty(el, "showClose", opts.showClose);
    if (opts.showCloseOnHover !== undefined) {
        setTypedProperty(el, "showCloseOnHover", opts.showCloseOnHover);
    }
    if (opts.onTabChange !== undefined) attachEvent(el, "tabchange", opts.onTabChange);
    if (opts.onTabClose !== undefined) attachEvent(el, "tabclose", opts.onTabClose);
    return el;
}

function split(child1, child2, options) {
    open();
    const opts = options || {};
    const h1 = child1 ? unwrapElement(child1, "split child1").handle : null;
    const h2 = child2 ? unwrapElement(child2, "split child2").handle : null;
    const el = wrapElement(symbols.IupSplit(h1, h2), "split");
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    return el;
}

function fill() {
    open();
    return wrapElement(symbols.IupFill(), "fill");
}

function space(options) {
    open();
    const el = wrapElement(symbols.IupSpace(), "space");
    applyCommonOptions(el, options);
    return el;
}

function zbox(children, options) {
    open();
    const opts = options || {};
    const el = wrapElement(createContainerHandle(symbols.IupZbox, children, "zbox"), "zbox");
    applyCommonOptions(el, opts);
    if (opts.valuePos !== undefined) setTypedProperty(el, "valuePos", opts.valuePos);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    return el;
}

function radio(child, options) {
    open();
    const childHandle = child ? unwrapElement(child, "radio child").handle : null;
    const el = wrapElement(symbols.IupRadio(childHandle), "radio");
    applyCommonOptions(el, options);
    return el;
}

function expander(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "expander child").handle : null;
    const el = wrapElement(symbols.IupExpander(childHandle), "expander");
    applyCommonOptions(el, opts);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.state !== undefined) setTypedProperty(el, "state", opts.state);
    if (opts.barPosition !== undefined) setTypedProperty(el, "barPosition", opts.barPosition);
    if (opts.barSize !== undefined) setTypedProperty(el, "barSize", opts.barSize);
    if (opts.onAction !== undefined) attachEvent(el, "action", opts.onAction);
    if (opts.onToggle !== undefined) attachEvent(el, "action", opts.onToggle);
    if (opts.onOpenClose !== undefined) attachEvent(el, "openclose", opts.onOpenClose);
    return el;
}

function multiBox(children, options) {
    open();
    const opts = options || {};
    const el = wrapElement(
        createContainerHandle(symbols.IupMultiBox, children, "multiBox"),
        "multiBox",
    );
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.margin !== undefined) setTypedProperty(el, "margin", opts.margin);
    if (opts.gapHoriz !== undefined) setTypedProperty(el, "gapHoriz", opts.gapHoriz);
    if (opts.gapVert !== undefined) setTypedProperty(el, "gapVert", opts.gapVert);
    return el;
}

function cbox(children, options) {
    open();
    const el = wrapElement(createContainerHandle(symbols.IupCbox, children, "cbox"), "cbox");
    applyCommonOptions(el, options);
    return el;
}

function sbox(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "sbox child").handle : null;
    const el = wrapElement(symbols.IupSbox(childHandle), "sbox");
    applyCommonOptions(el, opts);
    if (opts.direction !== undefined) setTypedProperty(el, "direction", opts.direction);
    if (opts.color !== undefined) setTypedProperty(el, "color", opts.color);
    if (opts.barSize !== undefined) setTypedProperty(el, "barSize", opts.barSize);
    if (opts.showGrip !== undefined) setTypedProperty(el, "showGrip", opts.showGrip);
    return el;
}

function backgroundBox(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "backgroundBox child").handle : null;
    const el = wrapElement(symbols.IupBackgroundBox(childHandle), "backgroundBox");
    applyCommonOptions(el, opts);
    if (opts.bgColor !== undefined) setTypedProperty(el, "bgColor", opts.bgColor);
    if (opts.backColor !== undefined) setTypedProperty(el, "backColor", opts.backColor);
    if (opts.border !== undefined) setTypedProperty(el, "border", opts.border);
    return el;
}

function detachBox(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "detachBox child").handle : null;
    const el = wrapElement(symbols.IupDetachBox(childHandle), "detachBox");
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.color !== undefined) setTypedProperty(el, "color", opts.color);
    if (opts.barSize !== undefined) setTypedProperty(el, "barSize", opts.barSize);
    if (opts.showGrip !== undefined) setTypedProperty(el, "showGrip", opts.showGrip);
    if (opts.restoreWhenClosed !== undefined)
        setTypedProperty(el, "restoreWhenClosed", opts.restoreWhenClosed);
    if (opts.onDetached !== undefined) attachEvent(el, "detached", opts.onDetached);
    if (opts.onRestored !== undefined) attachEvent(el, "restored", opts.onRestored);
    return el;
}

function popover(child, options) {
    open();
    const opts = options || {};
    const childHandle = child ? unwrapElement(child, "popover child").handle : null;
    const el = wrapElement(symbols.IupPopover(childHandle), "popover");
    applyCommonOptions(el, opts);
    if (opts.anchor !== undefined) setTypedProperty(el, "anchor", opts.anchor);
    if (opts.placement !== undefined) setTypedProperty(el, "placement", opts.placement);
    if (opts.arrow !== undefined) setTypedProperty(el, "arrow", opts.arrow);
    if (opts.autoHide !== undefined) setTypedProperty(el, "autoHide", opts.autoHide);
    if (opts.offsetX !== undefined) setTypedProperty(el, "offsetX", opts.offsetX);
    if (opts.offsetY !== undefined) setTypedProperty(el, "offsetY", opts.offsetY);
    if (opts.onShow !== undefined) attachEvent(el, "show", opts.onShow);
    return el;
}

// --- Controls ---

function label(text, options) {
    open();
    const el = wrapElement(
        symbols.IupLabel(text === undefined || text === null ? "" : String(text)),
        "label",
    );
    applyCommonOptions(el, options);
    return el;
}

function button(text, options) {
    open();
    const opts = options || {};
    const el = wrapElement(
        symbols.IupButton(text === undefined || text === null ? "" : String(text)),
        "button",
    );
    applyCommonOptions(el, opts);
    if (opts.flat !== undefined) setTypedProperty(el, "flat", opts.flat);
    if (opts.expand === undefined) setAttribute(el, "EXPAND", Expand.No);
    if (opts.onClick !== undefined) attachEvent(el, "click", opts.onClick);
    return el;
}

function text(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupText(), "text");
    if (opts.multiline) setTypedProperty(el, "multiline", true);
    applyCommonOptions(el, opts);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.readonly !== undefined) setTypedProperty(el, "readonly", opts.readonly);
    if (opts.password !== undefined) setTypedProperty(el, "password", opts.password);
    if (opts.placeholder !== undefined) setTypedProperty(el, "placeholder", opts.placeholder);
    if (opts.visibleColumns !== undefined)
        setTypedProperty(el, "visibleColumns", opts.visibleColumns);
    if (opts.visibleLines !== undefined) setTypedProperty(el, "visibleLines", opts.visibleLines);
    if (opts.padding !== undefined) setTypedProperty(el, "padding", opts.padding);
    if (opts.formatting !== undefined) setTypedProperty(el, "formatting", opts.formatting);
    if (opts.wordWrap !== undefined) setTypedProperty(el, "wordWrap", opts.wordWrap);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function toggle(title, options) {
    open();
    const opts = options || {};
    const el = wrapElement(
        symbols.IupToggle(title === undefined || title === null ? "" : String(title)),
        "toggle",
    );
    applyCommonOptions(el, opts);
    if (opts.checked !== undefined) setTypedProperty(el, "checked", opts.checked);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    if (opts.onClick !== undefined) attachEvent(el, "click", opts.onClick);
    return el;
}

function list(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupList(), "list");
    applyCommonOptions(el, opts);
    if (opts.dropdown !== undefined) setTypedProperty(el, "dropdown", opts.dropdown);
    if (opts.multiple !== undefined) setTypedProperty(el, "multiple", opts.multiple);
    if (Array.isArray(opts.items)) setListItems(el, opts.items);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    if (opts.onSelect !== undefined) attachEvent(el, "select", opts.onSelect);
    if (opts.onDblClick !== undefined) attachEvent(el, "dblclick", opts.onDblClick);
    return el;
}

function progress(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupProgressBar(), "progress");
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.min !== undefined) setTypedProperty(el, "min", opts.min);
    if (opts.max !== undefined) setTypedProperty(el, "max", opts.max);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.marquee !== undefined) setTypedProperty(el, "marquee", opts.marquee);
    return el;
}

function slider(options) {
    open();
    const opts = options || {};
    const orientation = opts.orientation
        ? encodeAttribute("ORIENTATION", opts.orientation, "slider")
        : encodeAttribute("ORIENTATION", Orientation.Horizontal, "slider");
    const el = wrapElement(symbols.IupVal(orientation), "slider");
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.min !== undefined) setTypedProperty(el, "min", opts.min);
    if (opts.max !== undefined) setTypedProperty(el, "max", opts.max);
    if (opts.step !== undefined) setTypedProperty(el, "step", opts.step);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function separator() {
    open();
    return wrapElement(symbols.IupSeparator(), "separator");
}

function link(url, title, options) {
    open();
    let opts = options;
    let linkTitle = title;
    if (typeof title === "object" && title !== null) {
        opts = title;
        linkTitle = opts.title !== undefined ? opts.title : opts.text;
    }
    const o = opts || {};
    const urlStr = url === undefined || url === null ? "" : String(url);
    const titleStr = linkTitle === undefined || linkTitle === null ? urlStr : String(linkTitle);
    const el = wrapElement(symbols.IupLink(urlStr, titleStr), "link");
    applyCommonOptions(el, o);
    if (o.onClick !== undefined) attachEvent(el, "click", o.onClick);
    return el;
}

function datePick(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupDatePick(), "datePick");
    applyCommonOptions(el, opts);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.minDate !== undefined) setTypedProperty(el, "minDate", opts.minDate);
    if (opts.maxDate !== undefined) setTypedProperty(el, "maxDate", opts.maxDate);
    if (opts.order !== undefined) setTypedProperty(el, "order", opts.order);
    if (opts.separator !== undefined) setTypedProperty(el, "separator", opts.separator);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function calendar(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupCalendar(), "calendar");
    applyCommonOptions(el, opts);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.minDate !== undefined) setTypedProperty(el, "minDate", opts.minDate);
    if (opts.maxDate !== undefined) setTypedProperty(el, "maxDate", opts.maxDate);
    if (opts.weekNumbers !== undefined) setTypedProperty(el, "weekNumbers", opts.weekNumbers);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function tree(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupTree(), "tree");
    applyCommonOptions(el, opts);
    if (opts.addExpanded !== undefined) setTypedProperty(el, "addExpanded", opts.addExpanded);
    if (opts.showRename !== undefined) setTypedProperty(el, "showRename", opts.showRename);
    if (opts.showToggle !== undefined) setTypedProperty(el, "showToggle", opts.showToggle);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.onSelect !== undefined) attachEvent(el, "select", opts.onSelect);
    if (opts.onBranchOpen !== undefined) attachEvent(el, "branchopen", opts.onBranchOpen);
    if (opts.onBranchClose !== undefined) attachEvent(el, "branchclose", opts.onBranchClose);
    if (opts.onExecuteLeaf !== undefined) attachEvent(el, "executeleaf", opts.onExecuteLeaf);
    if (opts.onExecuteBranch !== undefined) attachEvent(el, "executebranch", opts.onExecuteBranch);
    if (opts.onRename !== undefined) attachEvent(el, "rename", opts.onRename);
    if (opts.onRightClick !== undefined) attachEvent(el, "rightclick", opts.onRightClick);
    if (opts.onToggleValue !== undefined) attachEvent(el, "togglevalue", opts.onToggleValue);
    return el;
}

function table(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupTable(), "table");
    applyCommonOptions(el, opts);
    if (opts.numcol !== undefined) setTypedProperty(el, "numcol", opts.numcol);
    if (opts.numlin !== undefined) setTypedProperty(el, "numlin", opts.numlin);
    if (Array.isArray(opts.headers)) setTableHeaders(el, opts.headers);
    if (Array.isArray(opts.rows)) setTableRows(el, opts.rows);
    if (opts.selectionMode !== undefined) setTypedProperty(el, "selectionMode", opts.selectionMode);
    if (opts.showGrid !== undefined) setTypedProperty(el, "showGrid", opts.showGrid);
    if (opts.editable !== undefined) setTypedProperty(el, "editable", opts.editable);
    if (opts.sortable !== undefined) setTypedProperty(el, "sortable", opts.sortable);
    if (opts.alternateRows !== undefined) setTypedProperty(el, "alternateRows", opts.alternateRows);
    if (opts.stretchLast !== undefined) setTypedProperty(el, "stretchLast", opts.stretchLast);
    if (opts.visibleColumns !== undefined)
        setTypedProperty(el, "visibleColumns", opts.visibleColumns);
    if (opts.visibleLines !== undefined) setTypedProperty(el, "visibleLines", opts.visibleLines);
    if (opts.onClick !== undefined) attachEvent(el, "click", opts.onClick);
    if (opts.onRightClick !== undefined) attachEvent(el, "rightclick", opts.onRightClick);
    if (opts.onSelect !== undefined) attachEvent(el, "select", opts.onSelect);
    if (opts.onSort !== undefined) attachEvent(el, "sort", opts.onSort);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function dial(options) {
    open();
    const opts = options || {};
    const orientation = opts.orientation
        ? encodeAttribute("ORIENTATION", opts.orientation, "dial")
        : encodeAttribute("ORIENTATION", DialOrientation.Horizontal, "dial");
    const el = wrapElement(symbols.IupDial(orientation), "dial");
    applyCommonOptions(el, opts);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.density !== undefined) setTypedProperty(el, "density", opts.density);
    if (opts.fgColor !== undefined) setTypedProperty(el, "fgColor", opts.fgColor);
    if (opts.bgColor !== undefined) setTypedProperty(el, "bgColor", opts.bgColor);
    if (opts.flat !== undefined) setTypedProperty(el, "flat", opts.flat);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function colorBar(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupColorbar(), "colorBar");
    applyCommonOptions(el, opts);
    if (opts.orientation !== undefined) setTypedProperty(el, "orientation", opts.orientation);
    if (opts.numCells !== undefined) setTypedProperty(el, "numCells", opts.numCells);
    if (opts.numParts !== undefined) setTypedProperty(el, "numParts", opts.numParts);
    if (opts.squared !== undefined) setTypedProperty(el, "squared", opts.squared);
    if (opts.showSecondary !== undefined) setTypedProperty(el, "showSecondary", opts.showSecondary);
    if (opts.onSelect !== undefined) attachEvent(el, "select", opts.onSelect);
    if (opts.onSwitch !== undefined) attachEvent(el, "switch", opts.onSwitch);
    if (opts.onExtended !== undefined) attachEvent(el, "extended", opts.onExtended);
    return el;
}

function colorBrowser(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupColorBrowser(), "colorBrowser");
    applyCommonOptions(el, opts);
    if (opts.rgb !== undefined) setTypedProperty(el, "rgb", opts.rgb);
    if (opts.hsi !== undefined) setTypedProperty(el, "hsi", opts.hsi);
    if (opts.bgColor !== undefined) setTypedProperty(el, "bgColor", opts.bgColor);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

// --- Menus & predefined dialogs ---

function menu(children) {
    open();
    return wrapElement(createContainerHandle(symbols.IupMenu, children, "menu"), "menu");
}

function submenu(title, child) {
    open();
    const childHandle = child ? unwrapElement(child, "submenu child").handle : null;
    return wrapElement(symbols.IupSubmenu(String(title), childHandle), "submenu");
}

function item(title, options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupMenuItem(String(title)), "item");
    if (opts.active !== undefined) setTypedProperty(el, "active", opts.active);
    if (opts.checked !== undefined) setTypedProperty(el, "checked", opts.checked);
    if (opts.onClick !== undefined) attachEvent(el, "click", opts.onClick);
    return el;
}

function menuSeparator() {
    open();
    return wrapElement(symbols.IupMenuSeparator(), "menuSeparator");
}

function fileDialog(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupFileDlg(), "fileDialog");
    const dlgType =
        opts.type !== undefined
            ? opts.type
            : opts.dialogType !== undefined
              ? opts.dialogType
              : DialogType.Open;
    setAttribute(el, "DIALOGTYPE", dlgType);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.directory !== undefined) setTypedProperty(el, "directory", opts.directory);
    if (opts.filter !== undefined) setTypedProperty(el, "filter", opts.filter);
    if (opts.multiple !== undefined) setTypedProperty(el, "multiple", opts.multiple);
    return el;
}

function messageDialog(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupMessageDlg(), "messageDialog");
    setAttribute(el, "DIALOGTYPE", opts.type !== undefined ? opts.type : MessageType.Information);
    setAttribute(el, "BUTTONS", opts.buttons !== undefined ? opts.buttons : MessageButtons.Ok);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.message !== undefined) setTypedProperty(el, "message", opts.message);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    return el;
}

function colorDialog(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupColorDlg(), "colorDialog");
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.valueHex !== undefined) setTypedProperty(el, "valueHex", opts.valueHex);
    if (opts.alpha !== undefined) setTypedProperty(el, "alpha", opts.alpha);
    if (opts.showAlpha !== undefined) setTypedProperty(el, "showAlpha", opts.showAlpha);
    if (opts.showColorTable !== undefined)
        setTypedProperty(el, "showColorTable", opts.showColorTable);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    return el;
}

function fontDialog(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupFontDlg(), "fontDialog");
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.value !== undefined) setTypedProperty(el, "value", opts.value);
    if (opts.previewText !== undefined) setTypedProperty(el, "previewText", opts.previewText);
    return el;
}

function progressDialog(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupProgressDlg(), "progressDialog");
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.description !== undefined) setTypedProperty(el, "description", opts.description);
    if (opts.totalCount !== undefined) setTypedProperty(el, "totalCount", opts.totalCount);
    if (opts.count !== undefined) setTypedProperty(el, "count", opts.count);
    if (opts.percent !== undefined) setTypedProperty(el, "percent", opts.percent);
    if (opts.onCancel !== undefined) attachEvent(el, "cancel", opts.onCancel);
    return el;
}

// --- Non-visual & system utilities ---

function timer(milliseconds, handler) {
    open();
    const el = wrapElement(symbols.IupTimer(), "timer");
    setAttribute(el, "TIME", milliseconds);
    if (handler !== undefined && handler !== null) {
        attachEvent(el, "tick", handler);
    }
    setTypedProperty(el, "run", true);
    return el;
}

function clipboard() {
    open();
    return wrapElement(symbols.IupClipboard(), "clipboard");
}

// A single native clipboard element stays alive between calls. Creating and
// destroying one just for a pasteboard write is unreliable inside Cocoa's
// nested menu-tracking loop, so browser-style writes use this standby handle.
let standbyClipboardHandle = null;
let standbyClipboardTeardownRegistered = false;

function ensureStandbyClipboard() {
    open();
    if (!standbyClipboardHandle) {
        const handle = symbols.IupClipboard();
        if (handle === null || handle === undefined) {
            throw new Error("IupClipboard returned NULL");
        }
        standbyClipboardHandle = handle;
        if (!standbyClipboardTeardownRegistered) {
            standbyClipboardTeardownRegistered = true;
            addTeardownHook(() => {
                const active = standbyClipboardHandle;
                standbyClipboardHandle = null;
                if (active) {
                    try {
                        symbols.IupDestroy(active);
                    } catch {
                        // Already destroyed during GUI teardown.
                    }
                }
            });
        }
    }
    return standbyClipboardHandle;
}

clipboard.writeText = function writeText(text) {
    if (typeof text !== "string") {
        throw new TypeError("gui.clipboard.writeText(text) expects a string");
    }
    const handle = ensureStandbyClipboard();
    // Clear first so every platform replaces the previous clipboard formats.
    symbols.IupStoreAttribute(handle, "TEXT", null);
    symbols.IupStoreAttribute(handle, "TEXT", text);
};

clipboard.readText = function readText() {
    const value = symbols.IupGetAttribute(ensureStandbyClipboard(), "TEXT");
    return value === null || value === undefined ? "" : String(value);
};

// Create the standby handle as soon as the GUI opens, before any menu popup
// enters Cocoa's nested tracking loop.
addOpenHook(ensureStandbyClipboard);

function tray(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupTray(), "tray");
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.tip !== undefined) setTypedProperty(el, "tip", opts.tip);
    if (opts.menu !== undefined) setTypedProperty(el, "menu", opts.menu);
    if (opts.onClick !== undefined) attachEvent(el, "click", opts.onClick);
    if (opts.visible !== undefined) setTypedProperty(el, "visible", opts.visible);
    return el;
}

function notify(options) {
    open();
    const opts = options || {};
    const el = wrapElement(symbols.IupNotify(), "notify");
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.body !== undefined) setTypedProperty(el, "body", opts.body);
    if (opts.icon !== undefined) setTypedProperty(el, "icon", opts.icon);
    if (opts.timeout !== undefined) setTypedProperty(el, "timeout", opts.timeout);
    if (opts.silent !== undefined) setTypedProperty(el, "silent", opts.silent);
    if (opts.onAction !== undefined) attachEvent(el, "action", opts.onAction);
    if (opts.onDismiss !== undefined) attachEvent(el, "dismiss", opts.onDismiss);
    return el;
}

function focus(element) {
    const el = unwrapElement(element, "focus(element)");
    el.focus();
    return el;
}

module.exports = {
    Element,
    TYPED_PROPS,
    wrapElement,
    unwrapElement,
    applyCommonOptions,
    applyAutoMinSize,
    resolveTypedAttr,
    setAttribute,
    getAttribute,
    setTypedProperty,
    getTypedProperty,
    setListItems,
    setTableHeaders,
    setTableRows,
    dialog,
    vbox,
    hbox,
    grid,
    zbox,
    radio,
    expander,
    multiBox,
    cbox,
    sbox,
    backgroundBox,
    detachBox,
    popover,
    frame,
    scroll,
    tabs,
    split,
    fill,
    space,
    label,
    button,
    text,
    toggle,
    list,
    progress,
    slider,
    separator,
    link,
    datePick,
    calendar,
    tree,
    table,
    dial,
    colorBar,
    colorBrowser,
    menu,
    submenu,
    item,
    menuSeparator,
    fileDialog,
    messageDialog,
    colorDialog,
    fontDialog,
    progressDialog,
    timer,
    clipboard,
    tray,
    notify,
    focus,
    Align,
    Expand,
    Resize,
    Orientation,
    DialOrientation,
    ExpanderState,
    BarPosition,
    Direction,
    SelectionMode,
    Placement,
    DialogType,
    MessageType,
    MessageButtons,
};
