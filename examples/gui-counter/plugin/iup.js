"use strict";

// A minimal IUP binding for onde, loaded through `onde:ffi`.
//
// This is a prototype of the plugin shape ADR-0012 describes: a dylib and a glue, no runtime
// support, no C module. It is deliberately small — four widget constructors, attributes,
// callbacks, a pump and a quit path — but it encodes the rules the spike found the hard way:
//
//   1. `IupSetAttribute` keeps the caller's pointer; a string that came from JavaScript is a
//      temporary. This module never declares that symbol, so it cannot be called by accident;
//      every write goes through `IupStoreAttribute`, which copies.
//   2. `IupLoopStep` never blocks: one pump tick per JS interval, never a blocking main loop.
//   3. A callback runs inside IUP's own dispatch. Tearing the toolkit down from there is a
//      use-after-free, so `quit()` defers to the next turn when it is called from a callback.
//   4. `ffi.Callback` objects are leaked unless closed, so every one is registered and closed on
//      destroy or quit.

const path = require("path");
const ffi = require("onde:ffi");

const IH = ffi.Ptr;

// IUP return codes (iup.h).
const IUP_DEFAULT = -2;
const IUP_CLOSE = -3;
const IUP_IGNORE = -1;

const LIB_PATH = process.env.IUP_LIB || path.resolve(__dirname, "lib", "libiup.4.dylib");
// The shim links @rpath/libiup.4.dylib, and JavaScript loads that same file, so dyld builds one
// IUP image with one set of globals. Loading a symlink with another name would build two.
const SHIM_PATH = process.env.GUI_SHIM || path.resolve(__dirname, "lib", "libgui.dylib");

const lib = ffi.dlopen(LIB_PATH, {
    IupOpen:            { args: [IH, IH], ret: ffi.i32 },
    IupClose:           { args: [], ret: ffi.voidType },
    IupVersion:         { args: [], ret: ffi.cstring },

    IupDialog:          { args: [IH], ret: IH },
    IupLabel:           { args: [ffi.cstring], ret: IH },
    IupButton:          { args: [ffi.cstring, ffi.cstring], ret: IH },
    IupVbox:            { args: [IH], varargs: true, ret: IH },
    IupHbox:            { args: [IH], varargs: true, ret: IH },
    IupTimer:           { args: [], ret: IH },

    // Deliberately not declared: IupSetAttribute. See rule 1 above.
    IupStoreAttribute:  { args: [IH, ffi.cstring, ffi.cstring], ret: ffi.voidType },
    IupGetAttribute:    { args: [IH, ffi.cstring], ret: ffi.cstring },
    IupSetCallback:     { args: [IH, ffi.cstring, IH], ret: IH },
    IupGetCallback:     { args: [IH, ffi.cstring], ret: IH },

    IupShow:            { args: [IH], ret: ffi.i32 },
    IupHide:            { args: [IH], ret: ffi.voidType },
    IupDestroy:         { args: [IH], ret: ffi.voidType },

    IupLoopStep:        { args: [], ret: ffi.i32 },
});

const shim = ffi.dlopen(SHIM_PATH, {
    gui_dispatch: { args: [IH], ret: ffi.voidType },
    gui_on:       { args: [IH, ffi.cstring, ffi.i32], ret: ffi.i32 },
    gui_forget:   { args: [IH], ret: ffi.voidType },
    gui_step:     { args: [], ret: ffi.i32 },
    gui_wait_until: { args: [ffi.i32, ffi.i32, ffi.i32], ret: ffi.i32 },
    gui_drain:    { args: [], ret: ffi.voidType },
    gui_latency:  { args: [], ret: ffi.cstring },
    gui_latency_reset: { args: [], ret: ffi.voidType },
    gui_wait_count: { args: [], ret: ffi.i64 },
    gui_wait_reset: { args: [], ret: ffi.voidType },
});

const state = {
    opened: false,
    running: false,
    stepping: false,
    pump: null,
    dialogs: new Set(),
    byHandle: new Map(),   // address string -> Element
    callbacks: new Set(),  // every live ffi.Callback
    messages: new Map(),   // message id -> variant, filled by Element.on(msg)
    dispatchCallback: null,
    iterations: 0,
    source: null,
    resolve: null,
};

const ATTR_ALIASES = { text: "TITLE", title: "TITLE", size: "SIZE", value: "VALUE" };

// --- typed attribute values -------------------------------------------------------------------
//
// IUP's vocabulary is strings: "ACENTER", "HORIZONTAL". Exposed raw, the string is the API and a
// typo is a silently ignored attribute. Each accepted value here is a frozen variant branded with
// its enum kind, so the wrong kind, or a bare string where an enum belongs, is a TypeError instead
// of a no-op in C. This is the JavaScript spelling of a Rust enum: a sealed set of variants.
const ENUM = Symbol("onde.gui.enum");

function makeEnum(name, variants) {
    const out = {};
    for (const [key, value] of Object.entries(variants)) {
        out[key] = Object.freeze({
            [ENUM]: name,
            name: key,
            value,
            toString() { return value; },
            [Symbol.toPrimitive]() { return value; },
        });
    }
    Object.defineProperty(out, "name", { value: name });
    return Object.freeze(out);
}

const Align = makeEnum("Align", { Left: "ALEFT", Center: "ACENTER", Right: "ARIGHT" });
const Expand = makeEnum("Expand", {
    No: "NO",
    Yes: "YES",
    Horizontal: "HORIZONTAL",
    Vertical: "VERTICAL",
    HorizontalFree: "HORIZONTALFREE",
    VerticalFree: "VERTICALFREE",
});
const Resize = makeEnum("Resize", { No: "NO", Yes: "YES" });

const ENUM_ATTRIBUTES = { ALIGNMENT: Align, EXPAND: Expand, RESIZE: Resize };

function variantsOf(enumType) {
    return Object.keys(enumType).join(" | ");
}

function isMessage(value) {
    return typeof value === "object" && value !== null && Boolean(value[ENUM]) && Number.isInteger(value.value);
}

function encodeAttribute(name, value) {
    const enumType = ENUM_ATTRIBUTES[name];
    if (typeof value === "object" && value[ENUM]) {
        if (enumType && value[ENUM] !== enumType.name) {
            throw new TypeError(`${name} takes ${enumType.name} (${variantsOf(enumType)}), not ${value[ENUM]}`);
        }
        return value.value;
    }
    if (enumType) {
        throw new TypeError(`${name} takes ${enumType.name} (${variantsOf(enumType)}), not ${JSON.stringify(value)}`);
    }
    if (typeof value === "boolean") return value ? "YES" : "NO";
    return String(value);
}

// IUP registers callbacks under the name the C driver reads, and that name is not uniform:
// buttons read "ACTION", dialogs read "CLOSE_CB", timers read "ACTION_CB". Appending "_CB" to a
// property name is therefore wrong for buttons — the pointer is stored, and nothing ever reads it.
const CALLBACK_NAMES = { action: "ACTION", close: "CLOSE_CB", click: "ACTION" };

function callbackName(prop) {
    const key = String(prop).replace(/^on/i, "").toLowerCase();
    if (CALLBACK_NAMES[key]) return CALLBACK_NAMES[key];
    // A name that already carries the suffix must not get a second one ("action_cb" is the timer's
    // real callback name, not a property alias).
    const upper = key.toUpperCase();
    return upper.endsWith("_CB") ? upper : upper + "_CB";
}

function address(handle) {
    return handle.address.toString();
}

function setAttribute(el, name, value) {
    const attribute = String(name).toUpperCase();
    // `null` clears to the class default, which is what IupStoreAttribute with NULL does.
    if (value === null || value === undefined) {
        lib.symbols.IupStoreAttribute(el.handle, attribute, null);
        return;
    }
    const encoded = encodeAttribute(attribute, value);
    lib.symbols.IupStoreAttribute(el.handle, attribute, encoded);
    if (attribute === "FONT" || attribute === "ALIGNMENT") el.styles.set(attribute, encoded);

    // The Cocoa driver replaces an attributed label text with a plain string on TITLE updates, which
    // drops the cell's font and paragraph style. Re-applying them after the title keeps the style;
    // ordering matters (font before title is reset again by the title write).
    if (attribute === "TITLE") {
        // Clearing first is the point: IUP skips a setter whose value is unchanged, and the title
        // write is what dropped the style. "" then the value forces the driver to re-apply.
        for (const style of ["FONT", "ALIGNMENT"]) {
            const saved = el.styles.get(style);
            if (saved === undefined) continue;
            lib.symbols.IupStoreAttribute(el.handle, style, null);
            lib.symbols.IupStoreAttribute(el.handle, style, saved);
        }
    }
}

function getAttribute(el, name) {
    const attribute = String(name).toUpperCase();
    const value = lib.symbols.IupGetAttribute(el.handle, attribute);
    if (value === null) return undefined;
    const enumType = ENUM_ATTRIBUTES[attribute];
    if (enumType) {
        for (const key of Object.keys(enumType)) {
            if (enumType[key].value === value) return enumType[key];
        }
    }
    return value;
}

class Element {
    constructor(handle, kind) {
        this.handle = handle;
        this.kind = kind;
        this.refs = new Map();  // callback name -> ffi.Callback
        this.styles = new Map(); // FONT/ALIGNMENT as last set, to re-apply after a TITLE update
        state.byHandle.set(address(handle), this);
    }

    set(name, value) {
        setAttribute(this, name, value);
        return this;
    }

    get(name) {
        return getAttribute(this, name);
    }

    on(name, handler) {
        const callback = callbackName(name);
        if (typeof handler === "function") {
            registerCallback(this, callback, handler);
            return this;
        }
        if (isMessage(handler)) {
            // Handlers as data: no closure, no per-widget ffi.Callback. The shim owns one trampoline
            // per callback kind and hands the id back to the single dispatcher.
            state.messages.set(handler.value, handler);
            shim.symbols.gui_on(this.handle, callback, handler.value);
            return this;
        }
        throw new TypeError(`on(${name}) takes a function or a message variant`);
    }

    show() {
        lib.symbols.IupShow(this.handle);
        return this;
    }

    hide() {
        lib.symbols.IupHide(this.handle);
        return this;
    }

    destroy() {
        shim.symbols.gui_forget(this.handle);
        for (const callback of this.refs.values()) {
            state.callbacks.delete(callback);
            callback.close();
        }
        this.refs.clear();
        lib.symbols.IupDestroy(this.handle);
        state.byHandle.delete(address(this.handle));
        state.dialogs.delete(this);
    }
}

function registerCallback(el, name, fn) {
    const previous = el.refs.get(name);
    if (previous) {
        previous.close();
        state.callbacks.delete(previous);
        el.refs.delete(name);
        lib.symbols.IupSetCallback(el.handle, name, null);
        if (!fn) return;
    }
    if (!fn) return;

    const fallbackReturn = name === "CLOSE_CB" ? IUP_CLOSE : IUP_DEFAULT;
    const callback = new ffi.Callback((handle) => {
        const target = state.byHandle.get(address(handle)) || el;
        try {
            const result = fn(target);
            return typeof result === "number" ? result : fallbackReturn;
        } catch (error) {
            // Never let a JS exception unwind through C. Report it on the next turn so the
            // message survives and the trampoline returns a sane value.
            setImmediate(() => { throw error; });
            return fallbackReturn;
        }
    }, { args: [IH], ret: ffi.i32 });

    el.refs.set(name, callback);
    state.callbacks.add(callback);
    lib.symbols.IupSetCallback(el.handle, name, callback.ptr);
}

function proxy(el) {
    return new Proxy(el, {
        get(target, key) {
            if (typeof key === "symbol" || key in target) return Reflect.get(target, key);
            return getAttribute(target, ATTR_ALIASES[key] || key);
        },
        set(target, key, value) {
            if (typeof key === "symbol" || Object.prototype.hasOwnProperty.call(target, key)) {
                return Reflect.set(target, key, value);
            }
            if (/^on[A-Z]/.test(key) && (typeof value === "function" || isMessage(value))) {
                target.on(key, value);
                return true;
            }
            setAttribute(target, ATTR_ALIASES[key] || key, value);
            return true;
        },
    });
}

function make(handle, kind) {
    if (handle === null) throw new Error(`IUP returned NULL while creating a ${kind}`);
    return proxy(new Element(handle, kind));
}

function childrenArgs(children, constructor) {
    if (children.length === 0) throw new Error(`${constructor} needs at least one child`);
    for (const child of children) {
        if (!(child instanceof Element)) throw new TypeError(`${constructor} children must be elements`);
    }
    return [children[0].handle, ...children.slice(1).map((child) => child.handle), null];
}

// --- public surface ---------------------------------------------------------------------------

function open() {
    if (state.opened) return;
    const result = lib.symbols.IupOpen(null, null);
    if (result !== 0 && result !== -1) throw new Error(`IupOpen failed with ${result}`);
    state.opened = true;
}

function version() {
    return lib.symbols.IupVersion();
}

function dialog(options) {
    open();
    const opts = options || {};
    const child = Array.isArray(opts.children) ? vbox(opts.children) : opts.children;
    const el = make(lib.symbols.IupDialog(child.handle), "dialog");
    if (opts.title !== undefined) setAttribute(el, "TITLE", opts.title);
    if (opts.size !== undefined) setAttribute(el, "SIZE", opts.size);
    if (opts.position !== undefined) setAttribute(el, "SCREENPOSITION", opts.position);
    if (opts.margin !== undefined) setAttribute(el, "MARGIN", opts.margin);
    if (opts.resizable !== undefined) setAttribute(el, "RESIZE", opts.resizable ? Resize.Yes : Resize.No);
    if (opts.topmost) setAttribute(el, "TOPMOST", "YES");
    if (opts.onClose) el.on("close", opts.onClose);
    state.dialogs.add(el);
    return el;
}

function label(text, options) {
    open();
    const el = make(lib.symbols.IupLabel(String(text)), "label");
    if (options && options.font) setAttribute(el, "FONT", options.font);
    if (options && options.align) setAttribute(el, "ALIGNMENT", options.align);
    if (options && options.expand) setAttribute(el, "EXPAND", options.expand);
    return el;
}

function button(text, options) {
    open();
    const opts = options || {};
    const el = make(lib.symbols.IupButton(String(text), null), "button");
    if (opts.font) setAttribute(el, "FONT", opts.font);
    if (opts.size) setAttribute(el, "SIZE", opts.size);
    // A button inside an expanding container otherwise absorbs an equal share of the extra width,
    // which turns three buttons into three full-height panels. Natural size is what a button wants.
    setAttribute(el, "EXPAND", opts.expand || Expand.No);
    if (opts.onClick) el.on("action", opts.onClick);
    return el;
}

/// An IUP timer whose callback is a message, so it dispatches through the same drain as a click.
/// This is also how the run-loop path is tested deterministically: a timer is a native event.
function timer(milliseconds, message) {
    open();
    const el = make(lib.symbols.IupTimer(), "timer");
    setAttribute(el, "TIME", milliseconds);
    el.on("action_cb", message);
    setAttribute(el, "RUN", "Yes");
    return el;
}

function applyBoxOptions(el, options) {
    const opts = options || {};
    if (opts.gap !== undefined) setAttribute(el, "GAP", opts.gap);
    if (opts.align) setAttribute(el, "ALIGNMENT", opts.align);
    if (opts.expand) setAttribute(el, "EXPAND", opts.expand);
    // Boxes carry an internal margin; leaving it on insets their children relative to a sibling that
    // fills the parent directly, which is what broke the row's edge alignment.
    if (opts.margin !== undefined) setAttribute(el, "MARGIN", opts.margin);
}

function vbox(children, options) {
    open();
    const el = make(lib.symbols.IupVbox(...childrenArgs(children, "vbox")), "vbox");
    applyBoxOptions(el, options);
    return el;
}

function hbox(children, options) {
    open();
    const el = make(lib.symbols.IupHbox(...childrenArgs(children, "hbox")), "hbox");
    applyBoxOptions(el, options);
    return el;
}

function show(el) {
    open();
    return el.show();
}



/// Tear the toolkit down without a running loop: the same teardown `quit` performs. Used by the
/// benchmark's "no loop" arm so the floor pays for the same cleanup.
function close() {
    for (const el of [...state.dialogs]) {
        try {
            el.destroy();
        } catch {
            // Already gone.
        }
    }
    if (state.opened) {
        lib.symbols.IupClose();
        state.opened = false;
    }
    for (const callback of state.callbacks) callback.close();
    state.callbacks.clear();
    state.byHandle.clear();
}

function quit(code) {
    if (state.stepping) {
        // Called from inside an IUP callback: tear down on the next turn instead.
        setImmediate(() => quit(code));
        return;
    }
    if (!state.running) return;
    state.running = false;
    if (state.source) {
        state.source.unregister();
        state.source = null;
    }
    if (state.pump) {
        state.pump();
        state.pump = null;
    }
    for (const el of [...state.dialogs]) {
        try {
            el.destroy();
        } catch {
            // A dialog IUP already hid is still ours to destroy; a second failure is not fatal.
        }
    }
    lib.symbols.IupClose();
    state.opened = false;
    for (const callback of state.callbacks) callback.close();
    state.callbacks.clear();
    state.byHandle.clear();
    if (state.dispatchCallback) {
        state.dispatchCallback.close();
        state.dispatchCallback = null;
        shim.symbols.gui_dispatch(null);
    }
    const resolve = state.resolve;
    state.resolve = null;
    if (resolve) resolve(code === undefined ? 0 : code);
}

// The single dispatcher: one ffi.Callback for the whole application.
function setDispatch(handler) {
    if (state.dispatchCallback) {
        state.dispatchCallback.close();
        state.dispatchCallback = null;
    }
    if (!handler) {
        shim.symbols.gui_dispatch(null);
        return;
    }

    const callback = new ffi.Callback((_target, name, id) => {
        const msg = state.messages.get(id);
        try {
            const result = handler(msg === undefined ? id : msg, name);
            if (typeof result === "number") return result;
        } catch (error) {
            setImmediate(() => { throw error; });
        }
        return name === "CLOSE_CB" ? IUP_CLOSE : IUP_DEFAULT;
    }, { args: [IH, ffi.cstring, ffi.i32], ret: ffi.i32 });

    state.dispatchCallback = callback;
    shim.symbols.gui_dispatch(callback.ptr);
}

function callbackDebug(el, name) {
    const stored = el.refs.get(name);
    const registered = lib.symbols.IupGetCallback(el.handle, name);
    return {
        name,
        stored: stored ? stored.ptr.hex : null,
        registered: registered ? registered.hex : null,
        match: Boolean(stored && registered && stored.ptr.address === registered.address),
    };
}

function run(options) {
    const opts = options || {};
    open();
    if (state.running) return Promise.resolve(0);
    state.running = true;

    // ADR-0014: the Cocoa run loop owns the thread's sleep. `onde:loop` gives it the deadline and the
    // waker; the runtime calls `wait` between turns and drains the queue as a normal turn. There is no
    // JavaScript timer in this path, so an idle window costs nothing.
    let loopModule = null;
    try {
        loopModule = require("onde:loop");
    } catch {
        loopModule = null;
    }

    const forcePump = process.env.GUI_FORCE_PUMP === "1";
    if (!forcePump && loopModule !== null && typeof shim.symbols.gui_wait_until === "function") {
        state.source = loopModule.register({
            // The host wants a boolean: whether the queue holds something to drain.
            wait: (ms, waker, signal) => shim.symbols.gui_wait_until(ms, waker, signal) !== 0,
            drain: () => shim.symbols.gui_drain(),
        });
        state.pump = () => { state.running = false; };
    } else {
        // Fallback for a runtime without `onde:loop`; `GUI_FORCE_PUMP` selects it for benchmarks.
        const interval = Number(process.env.GUI_PUMP_MS || opts.interval || 8);
        const timer = setInterval(() => {
            state.stepping = true;
            try {
                shim.symbols.gui_step();
                shim.symbols.gui_drain();
            } finally {
                state.stepping = false;
            }
        }, interval);
        state.pump = () => { clearInterval(timer); state.running = false; };
    }

    return new Promise((resolve) => {
        state.resolve = resolve;
    });
}

module.exports = {
    open,
    version,
    dialog,
    label,
    button,
    timer,
    hbox,
    vbox,
    show,
    close,
    run,
    quit,
    setAttribute,
    getAttribute,
    callbackDebug,
    stats: () => ({ iterations: state.iterations }),
    /// Dispatch latency (queue entry -> handler turn), as measured by the shim.
    latency: () => JSON.parse(shim.symbols.gui_latency()),
    resetLatency: () => shim.symbols.gui_latency_reset(),
    /// Number of blocking waits so far: the wake count of the loop-source arm.
    wakes: () => Number(shim.symbols.gui_wait_count()),
    resetWakes: () => shim.symbols.gui_wait_reset(),
    dispatch: setDispatch,
    enum: makeEnum,
    Align,
    Expand,
    Resize,
    constants: { IUP_DEFAULT, IUP_CLOSE, IUP_IGNORE },
};
