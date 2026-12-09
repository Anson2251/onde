"use strict";

// Element wrapper, strict typed properties, attribute bridge, and Tier-1 widgets (ADR-0017).

const { constants, symbols } = require("./binding");
const {
    Align,
    Expand,
    Resize,
    Orientation,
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
    attachEvent,
    detachEvent,
    forgetElement,
} = require("./events");

const IS_DARWIN = process.platform === "darwin";

// Strict whitelist of typed properties exposed on Element proxies.
// Unknown property writes throw TypeError; use el.set(attr, value) for raw IUP attributes.
const TYPED_PROPS = {
    // String / numeric attributes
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
    message: { attr: "VALUE" },

    // Validated enum attributes
    align: { attr: "ALIGNMENT" },
    expand: { attr: "EXPAND" },
    orientation: { attr: "ORIENTATION" },
    buttons: { attr: "BUTTONS" },
    dialogType: { attr: "DIALOGTYPE" },
    type: { attr: "DIALOGTYPE" },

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
};

function setAttribute(el, name, value) {
    const attribute = String(name).toUpperCase();
    if (value === null || value === undefined) {
        symbols.IupStoreAttribute(el.handle, attribute, null);
        return;
    }
    const encoded = encodeAttribute(attribute, value, el.kind);
    symbols.IupStoreAttribute(el.handle, attribute, encoded);

    if (IS_DARWIN) {
        if (attribute === "FONT" || attribute === "ALIGNMENT") {
            el.styles.set(attribute, encoded);
        }
        // IUP's Cocoa label driver resets attributed string styling on TITLE updates;
        // clearing then re-applying cached FONT/ALIGNMENT preserves the style.
        if (attribute === "TITLE" && el.kind === "label") {
            for (const style of ["FONT", "ALIGNMENT"]) {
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
    }

    const next = `${minW}x${minH}`;
    // Always call IupStoreAttribute unconditionally: IUP's Cocoa LayoutUpdateMethod resets
    // [NSWindow setContentMinSize:] to 1x1 on every IupRefresh(), so skipping identical values
    // would leave the NSWindow unconstrained.
    symbols.IupStoreAttribute(el.handle, "MINSIZE", next);
    if (el.explicitMaxSize) {
        symbols.IupStoreAttribute(el.handle, "MAXSIZE", el.explicitMaxSize);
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
    if (key === "menu" && el.kind === "dialog") {
        if (value === null || value === undefined) {
            symbols.IupSetAttributeHandle(el.handle, "MENU", null);
        } else {
            const menuEl = ensureElement(value, "dialog menu");
            symbols.IupSetAttributeHandle(el.handle, "MENU", menuEl.handle);
        }
        return;
    }

    const spec = TYPED_PROPS[key];
    if (!spec) {
        throw new TypeError(
            `Unknown property "${key}" on ${el.kind}; use el.set(attr, value) for raw IUP attributes`,
        );
    }

    if (spec.onOff) {
        if (typeof value !== "boolean") {
            throw new TypeError(`${key} expects a boolean, got ${typeof value}`);
        }
        setAttribute(el, spec.attr, value ? "ON" : "OFF");
        return;
    }
    if (spec.enumBool) {
        if (typeof value === "boolean") {
            setAttribute(el, spec.attr, value ? Resize.Yes : Resize.No);
        } else {
            setAttribute(el, spec.attr, value);
        }
        return;
    }
    if (spec.bool) {
        if (typeof value !== "boolean") {
            throw new TypeError(`${key} expects a boolean, got ${typeof value}`);
        }
        if (key === "shrink" && el.kind === "dialog") {
            el.allowShrink = value;
        }
        setAttribute(el, spec.attr, value);
        return;
    }
    if (key === "value" && el.kind === "text") {
        // Guard against resetting the caret when text value is already identical.
        const nextStr = value === null || value === undefined ? "" : String(value);
        if (getAttribute(el, "VALUE") === nextStr) return;
    }

    if (key === "minSize" && el.kind === "dialog") {
        el.explicitMinSize = value === null || value === undefined ? null : parseWxH(String(value));
    }
    if (key === "maxSize" && el.kind === "dialog") {
        el.explicitMaxSize = value === null || value === undefined ? null : String(value);
    }

    if (key === "margin" && (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid")) {
        setAttribute(el, "NMARGIN", value);
        return;
    }
    if (key === "gap" && (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid")) {
        setAttribute(el, "NGAP", value);
        return;
    }

    setAttribute(el, spec.attr, value);
    if ((key === "minSize" || key === "maxSize") && el.kind === "dialog") {
        applyAutoMinSize(el);
    }
}

function getTypedProperty(el, key) {
    const spec = TYPED_PROPS[key];
    if (!spec) return undefined;
    const attr =
        key === "margin" && (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid")
            ? "NMARGIN"
            : key === "gap" && (el.kind === "vbox" || el.kind === "hbox" || el.kind === "grid")
              ? "NGAP"
              : spec.attr;
    const val = getAttribute(el, attr);
    if (spec.onOff) return val === "ON";
    if (spec.enumBool) return val === Resize.Yes;
    if (spec.bool) return val === "YES";
    return val;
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

class Element {
    constructor(handle, kind) {
        this.handle = handle;
        this.kind = kind;
        this.destroyed = false;
        this.closureIds = new Map(); // IUP callback name -> minted negative id
        this.styles = new Map();
        this.explicitMinSize = null;
        this.explicitMaxSize = null;
        this.allowShrink = false;
    }

    set(name, value) {
        setAttribute(this, name, value);
        return this;
    }

    get(name) {
        return getAttribute(this, name);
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
        return symbols.IupPopup(this.handle, x, y);
    }

    hide() {
        symbols.IupHide(this.handle);
        return this;
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        forgetElement(this);
        const key = handleKey(this.handle);
        const mapped = state.byHandle.get(key);
        state.byHandle.delete(key);
        if (mapped) state.dialogs.delete(mapped);
        state.dialogs.delete(this);
        symbols.IupDestroy(this.handle);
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

function varargsChildren(children, constructorName, allowEmpty = false) {
    if (!Array.isArray(children)) {
        throw new TypeError(`${constructorName} requires an array of child elements`);
    }
    if (children.length === 0) {
        if (allowEmpty) return [null];
        throw new Error(`${constructorName} needs at least one child`);
    }
    const handles = [];
    for (const child of children) {
        handles.push(unwrapElement(child, `${constructorName} children`).handle);
    }
    handles.push(null);
    return handles;
}

function applyCommonOptions(el, opts) {
    if (!opts) return;
    if (opts.font !== undefined) setTypedProperty(el, "font", opts.font);
    if (opts.size !== undefined) setTypedProperty(el, "size", opts.size);
    if (opts.rastersize !== undefined) setTypedProperty(el, "rastersize", opts.rastersize);
    if (opts.expand !== undefined) setTypedProperty(el, "expand", opts.expand);
    if (opts.align !== undefined) setTypedProperty(el, "align", opts.align);
    if (opts.visible !== undefined) setTypedProperty(el, "visible", opts.visible);
    if (opts.active !== undefined) setTypedProperty(el, "active", opts.active);
    if (opts.tip !== undefined) setTypedProperty(el, "tip", opts.tip);
    if (opts.tabTitle !== undefined) setTypedProperty(el, "tabTitle", opts.tabTitle);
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
    const el = wrapElement(
        symbols.IupVbox(...varargsChildren(children || [], "vbox", true)),
        "vbox",
    );
    applyBoxOptions(el, options);
    return el;
}

function hbox(children, options) {
    open();
    const el = wrapElement(
        symbols.IupHbox(...varargsChildren(children || [], "hbox", true)),
        "hbox",
    );
    applyBoxOptions(el, options);
    return el;
}

function grid(children, options) {
    open();
    const opts = options || {};
    const el = wrapElement(
        symbols.IupGridBox(...varargsChildren(children || [], "grid", true)),
        "grid",
    );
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
            opts.children.length === 1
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
    if (opts.onClose !== undefined) attachEvent(el, "close", opts.onClose);
    if (opts.onResize !== undefined) attachEvent(el, "resize", opts.onResize);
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
    const el = wrapElement(
        symbols.IupTabs(...varargsChildren(children || [], "tabs", true)),
        "tabs",
    );
    applyCommonOptions(el, opts);
    if (opts.onChange !== undefined) attachEvent(el, "change", opts.onChange);
    if (opts.onTabChange !== undefined) attachEvent(el, "tabchange", opts.onTabChange);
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

// --- Menus & predefined dialogs ---

function menu(children) {
    open();
    return wrapElement(symbols.IupMenu(...varargsChildren(children || [], "menu", true)), "menu");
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
    setAttribute(el, "DIALOGTYPE", opts.type !== undefined ? opts.type : DialogType.Open);
    if (opts.title !== undefined) setTypedProperty(el, "title", opts.title);
    if (opts.directory !== undefined) setTypedProperty(el, "directory", opts.directory);
    if (opts.filter !== undefined) setTypedProperty(el, "filter", opts.filter);
    if (opts.multiple !== undefined) setAttribute(el, "MULTIPLEFILES", opts.multiple);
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

// --- Non-visual ---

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

module.exports = {
    Element,
    TYPED_PROPS,
    unwrapElement,
    applyAutoMinSize,
    setAttribute,
    getAttribute,
    setTypedProperty,
    getTypedProperty,
    setListItems,
    dialog,
    vbox,
    hbox,
    grid,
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
    menu,
    submenu,
    item,
    menuSeparator,
    fileDialog,
    messageDialog,
    timer,
    Align,
    Expand,
    Resize,
    Orientation,
    DialogType,
    MessageType,
    MessageButtons,
};
