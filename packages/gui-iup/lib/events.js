"use strict";

// Unified single-dispatcher event routing and loop lifecycle for @onde/gui-iup (ADR-0017).
//
// Both Elm-style message enums (positive IDs >= 1) and inline JS closures (auto-minted
// negative IDs <= -1) route through the single C shim dispatcher and drain strictly inside
// onde:loop macrotask turns.

const ffi = require("onde:ffi");
const { IH, CB_KIND, constants, symbols } = require("./binding");
const { isMessage } = require("./enums");

// Canonical callback table per widget kind: JS event alias -> [IUP callback name, GuiCallbackKind].
const COMMON_CALLBACKS = {
    key: ["K_ANY", CB_KIND.INT],
    k_any: ["K_ANY", CB_KIND.INT],
};

const WIDGET_CALLBACKS = {
    button: {
        ...COMMON_CALLBACKS,
        click: ["ACTION", CB_KIND.VOID],
        action: ["ACTION", CB_KIND.VOID],
    },
    item: {
        click: ["ACTION", CB_KIND.VOID],
        action: ["ACTION", CB_KIND.VOID],
    },
    dialog: {
        ...COMMON_CALLBACKS,
        close: ["CLOSE_CB", CB_KIND.CLOSE],
        close_cb: ["CLOSE_CB", CB_KIND.CLOSE],
        resize: ["RESIZE_CB", CB_KIND.INT2],
        resize_cb: ["RESIZE_CB", CB_KIND.INT2],
        show: ["SHOW_CB", CB_KIND.INT],
        show_cb: ["SHOW_CB", CB_KIND.INT],
    },
    timer: {
        tick: ["ACTION_CB", CB_KIND.VOID],
        action: ["ACTION_CB", CB_KIND.VOID],
        action_cb: ["ACTION_CB", CB_KIND.VOID],
    },
    text: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    toggle: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
        click: ["ACTION", CB_KIND.INT],
        action: ["ACTION", CB_KIND.INT],
    },
    list: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
        select: ["ACTION", CB_KIND.LIST_ACTION],
        action: ["ACTION", CB_KIND.LIST_ACTION],
        dblclick: ["DBLCLICK_CB", CB_KIND.INT_STR],
        dblclick_cb: ["DBLCLICK_CB", CB_KIND.INT_STR],
    },
    slider: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    tabs: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
        tabchange: ["TABCHANGEPOS_CB", CB_KIND.INT2],
        tabchangepos_cb: ["TABCHANGEPOS_CB", CB_KIND.INT2],
    },
    expander: {
        ...COMMON_CALLBACKS,
        action: ["ACTION", CB_KIND.VOID],
        toggle: ["ACTION", CB_KIND.VOID],
        openclose: ["OPENCLOSE_CB", CB_KIND.INT],
        openclose_cb: ["OPENCLOSE_CB", CB_KIND.INT],
    },
    detachBox: {
        ...COMMON_CALLBACKS,
        detach: ["DETACHED_CB", CB_KIND.PTR_INT2],
        detached: ["DETACHED_CB", CB_KIND.PTR_INT2],
        detached_cb: ["DETACHED_CB", CB_KIND.PTR_INT2],
        restore: ["RESTORED_CB", CB_KIND.PTR_INT2],
        restored: ["RESTORED_CB", CB_KIND.PTR_INT2],
        restored_cb: ["RESTORED_CB", CB_KIND.PTR_INT2],
    },
    popover: {
        ...COMMON_CALLBACKS,
        show: ["SHOW_CB", CB_KIND.INT],
        show_cb: ["SHOW_CB", CB_KIND.INT],
    },
    link: {
        ...COMMON_CALLBACKS,
        click: ["ACTION", CB_KIND.STR],
        action: ["ACTION", CB_KIND.STR],
    },
    datePick: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    calendar: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    tree: {
        ...COMMON_CALLBACKS,
        select: ["SELECTION_CB", CB_KIND.INT2],
        selection: ["SELECTION_CB", CB_KIND.INT2],
        selection_cb: ["SELECTION_CB", CB_KIND.INT2],
        branchopen: ["BRANCHOPEN_CB", CB_KIND.INT],
        branchopen_cb: ["BRANCHOPEN_CB", CB_KIND.INT],
        branchclose: ["BRANCHCLOSE_CB", CB_KIND.INT],
        branchclose_cb: ["BRANCHCLOSE_CB", CB_KIND.INT],
        executeleaf: ["EXECUTELEAF_CB", CB_KIND.INT],
        executeleaf_cb: ["EXECUTELEAF_CB", CB_KIND.INT],
        executebranch: ["EXECUTEBRANCH_CB", CB_KIND.INT],
        executebranch_cb: ["EXECUTEBRANCH_CB", CB_KIND.INT],
        rename: ["RENAME_CB", CB_KIND.INT_STR],
        rename_cb: ["RENAME_CB", CB_KIND.INT_STR],
        rightclick: ["RIGHTCLICK_CB", CB_KIND.INT],
        rightclick_cb: ["RIGHTCLICK_CB", CB_KIND.INT],
        togglevalue: ["TOGGLEVALUE_CB", CB_KIND.INT2],
        togglevalue_cb: ["TOGGLEVALUE_CB", CB_KIND.INT2],
    },
    table: {
        ...COMMON_CALLBACKS,
        click: ["CLICK_CB", CB_KIND.INT2_STR],
        click_cb: ["CLICK_CB", CB_KIND.INT2_STR],
        rightclick: ["RIGHTCLICK_CB", CB_KIND.INT2],
        rightclick_cb: ["RIGHTCLICK_CB", CB_KIND.INT2],
        select: ["ENTERITEM_CB", CB_KIND.INT2],
        enteritem: ["ENTERITEM_CB", CB_KIND.INT2],
        enteritem_cb: ["ENTERITEM_CB", CB_KIND.INT2],
        sort: ["SORT_CB", CB_KIND.INT],
        sort_cb: ["SORT_CB", CB_KIND.INT],
        change: ["VALUECHANGED_CB", CB_KIND.INT2],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.INT2],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.INT2],
    },
    dial: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    colorBar: {
        ...COMMON_CALLBACKS,
        select: ["SELECT_CB", CB_KIND.INT2],
        select_cb: ["SELECT_CB", CB_KIND.INT2],
        switch: ["SWITCH_CB", CB_KIND.INT2],
        switch_cb: ["SWITCH_CB", CB_KIND.INT2],
        extended: ["EXTENDED_CB", CB_KIND.INT],
        extended_cb: ["EXTENDED_CB", CB_KIND.INT],
    },
    colorBrowser: {
        ...COMMON_CALLBACKS,
        change: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged: ["VALUECHANGED_CB", CB_KIND.VOID],
        valuechanged_cb: ["VALUECHANGED_CB", CB_KIND.VOID],
    },
    colorDialog: {
        change: ["COLORUPDATE_CB", CB_KIND.VOID],
        colorupdate: ["COLORUPDATE_CB", CB_KIND.VOID],
        colorupdate_cb: ["COLORUPDATE_CB", CB_KIND.VOID],
    },
    progressDialog: {
        cancel: ["CANCEL_CB", CB_KIND.VOID],
        cancel_cb: ["CANCEL_CB", CB_KIND.VOID],
    },
    tray: {
        click: ["TRAYCLICK_CB", CB_KIND.INT3],
        trayclick: ["TRAYCLICK_CB", CB_KIND.INT3],
        trayclick_cb: ["TRAYCLICK_CB", CB_KIND.INT3],
    },
    notify: {
        action: ["NOTIFY_CB", CB_KIND.INT],
        notify: ["NOTIFY_CB", CB_KIND.INT],
        notify_cb: ["NOTIFY_CB", CB_KIND.INT],
        dismiss: ["DISMISS_CB", CB_KIND.INT],
        dismiss_cb: ["DISMISS_CB", CB_KIND.INT],
    },
};

const state = {
    opened: false,
    running: false,
    quitOnLastWindow: true,
    dialogs: new Set(),
    byHandle: new Map(), // address string -> Element proxy
    messages: new Map(), // positive id -> enum variant
    closures: new Map(), // negative id -> Function
    nextClosureId: -1,
    dispatchHandler: null,
    dispatchCallback: null,
    inDispatch: false,
    source: null,
    resolve: null,
    signalHandlers: null,
};

function handleKey(handle) {
    return handle ? handle.address.toString() : "";
}

function resolveCallback(kind, prop) {
    const key = String(prop).replace(/^on/i, "").toLowerCase();
    const table = WIDGET_CALLBACKS[kind] || COMMON_CALLBACKS;
    const entry = table[key];
    if (!entry) {
        const supported = Object.keys(table).join(", ");
        throw new TypeError(
            `Unknown event "${prop}" for widget "${kind}" (supported: ${supported})`,
        );
    }
    return entry;
}

function buildEvent(target, callbackName, arg1, arg2) {
    const ev = { target, callback: callbackName, arg1, arg2 };
    if (callbackName === "ACTION" && target && target.kind === "toggle") {
        ev.checked = arg1 !== 0;
    } else if (callbackName === "ACTION" && target && target.kind === "list") {
        ev.index = arg1;
        ev.selected = arg2 !== 0;
    } else if (callbackName === "DBLCLICK_CB") {
        ev.index = arg1;
    } else if (callbackName === "K_ANY") {
        ev.key = arg1;
    } else if (callbackName === "RESIZE_CB") {
        ev.width = arg1;
        ev.height = arg2;
    } else if (callbackName === "TABCHANGEPOS_CB") {
        ev.index = arg1;
        ev.previousIndex = arg2;
    } else if (callbackName === "OPENCLOSE_CB") {
        ev.open = arg1 !== 0;
    } else if (callbackName === "DETACHED_CB" || callbackName === "RESTORED_CB") {
        ev.x = arg1;
        ev.y = arg2;
    } else if (callbackName === "SHOW_CB") {
        ev.state = arg1;
    } else if (
        callbackName === "CLICK_CB" ||
        callbackName === "ENTERITEM_CB" ||
        (callbackName === "RIGHTCLICK_CB" && target && target.kind === "table") ||
        (callbackName === "VALUECHANGED_CB" && target && target.kind === "table")
    ) {
        ev.row = arg1;
        ev.col = arg2;
    } else if (callbackName === "SORT_CB") {
        ev.col = arg1;
    } else if (callbackName === "SELECTION_CB") {
        ev.nodeId = arg1;
        ev.selected = arg2 !== 0;
    } else if (callbackName === "TOGGLEVALUE_CB") {
        ev.nodeId = arg1;
        ev.checked = arg2 !== 0;
    } else if (
        callbackName === "BRANCHOPEN_CB" ||
        callbackName === "BRANCHCLOSE_CB" ||
        callbackName === "EXECUTELEAF_CB" ||
        callbackName === "EXECUTEBRANCH_CB" ||
        callbackName === "RENAME_CB" ||
        (callbackName === "RIGHTCLICK_CB" && target && target.kind === "tree")
    ) {
        ev.nodeId = arg1;
    } else if (callbackName === "SELECT_CB" || callbackName === "SWITCH_CB") {
        ev.cell = arg1;
        ev.type = arg2;
    } else if (callbackName === "EXTENDED_CB") {
        ev.cell = arg1;
    } else if (callbackName === "TRAYCLICK_CB") {
        ev.button = arg1;
        ev.pressed = (arg2 & 0xffff) !== 0;
        ev.doubleClick = ((arg2 >> 16) & 0xffff) !== 0;
    } else if (callbackName === "NOTIFY_CB" || callbackName === "DISMISS_CB") {
        ev.actionIndex = arg1;
    }
    return ev;
}

function handleDispatchedEvent(targetPtr, callbackName, msgId, arg1, arg2) {
    const target = targetPtr ? state.byHandle.get(handleKey(targetPtr)) || null : null;
    const ev = buildEvent(target, callbackName, arg1, arg2);
    let result;

    // Keep inDispatch true for the entire ffi.Callback frame so any quit() call (including
    // default CLOSE_CB quitOnLastWindow) defers teardown until the trampoline unwinds.
    state.inDispatch = true;
    try {
        try {
            if (msgId < 0) {
                const fn = state.closures.get(msgId);
                if (fn) result = fn(ev);
            } else if (msgId > 0) {
                if (state.dispatchHandler) {
                    const msg = state.messages.has(msgId) ? state.messages.get(msgId) : msgId;
                    result = state.dispatchHandler(msg, ev);
                }
            }
        } catch (error) {
            setImmediate(() => {
                throw error;
            });
        }

        if (callbackName === "CLOSE_CB") {
            const vetoed = result === false || result === constants.IUP_IGNORE;
            if (!vetoed) {
                if (target && !target.destroyed) {
                    target.destroy();
                }
                if (state.running && state.quitOnLastWindow && state.dialogs.size === 0) {
                    quit(0);
                }
            }
        }
    } finally {
        state.inDispatch = false;
    }
}

function ensureDispatcher() {
    if (state.dispatchCallback) return;
    const callback = new ffi.Callback(
        (targetPtr, callbackName, msgId, arg1, arg2) => {
            handleDispatchedEvent(targetPtr, callbackName, msgId, arg1, arg2);
        },
        { args: [IH, ffi.cstring, ffi.i32, ffi.i32, ffi.i32], ret: ffi.voidType },
    );
    state.dispatchCallback = callback;
    symbols.gui_dispatch(callback.ptr);
}

function setDispatch(handler) {
    if (handler !== null && handler !== undefined && typeof handler !== "function") {
        throw new TypeError("gui.dispatch(handler) requires a function or null");
    }
    state.dispatchHandler = handler || null;
    if (state.dispatchHandler) {
        ensureDispatcher();
    }
}

function registerDefaultClose(el) {
    ensureDispatcher();
    // Sentinel msgId 0 triggers default CLOSE_CB lifecycle (destroy + quitOnLastWindow).
    symbols.gui_on(el.handle, "CLOSE_CB", CB_KIND.CLOSE, 0);
}

function attachEvent(el, prop, handler) {
    const [iupName, cbKind] = resolveCallback(el.kind, prop);

    // Clear any previously minted closure for this callback name.
    const prevClosureId = el.closureIds.get(iupName);
    if (prevClosureId !== undefined) {
        state.closures.delete(prevClosureId);
        el.closureIds.delete(iupName);
    }

    if (handler === null || handler === undefined) {
        if (el.kind === "dialog" && iupName === "CLOSE_CB") {
            registerDefaultClose(el);
        } else {
            symbols.gui_off(el.handle, iupName);
        }
        return;
    }

    ensureDispatcher();

    if (typeof handler === "function") {
        const id = state.nextClosureId--;
        state.closures.set(id, handler);
        el.closureIds.set(iupName, id);
        if (symbols.gui_on(el.handle, iupName, cbKind, id) === 0) {
            state.closures.delete(id);
            el.closureIds.delete(iupName);
            throw new Error(`Failed to register callback "${iupName}" on ${el.kind}`);
        }
        return;
    }

    if (isMessage(handler)) {
        state.messages.set(handler.value, handler);
        if (symbols.gui_on(el.handle, iupName, cbKind, handler.value) === 0) {
            throw new Error(`Failed to register callback "${iupName}" on ${el.kind}`);
        }
        return;
    }

    throw new TypeError(
        `on("${prop}") takes a function or positive integer gui.enum message variant`,
    );
}

function detachEvent(el, prop) {
    attachEvent(el, prop, null);
}

function forgetElement(el) {
    symbols.gui_forget(el.handle);
    for (const id of el.closureIds.values()) {
        state.closures.delete(id);
    }
    el.closureIds.clear();
}

function detachSignals() {
    if (!state.signalHandlers) return;
    process.removeListener("SIGINT", state.signalHandlers.sigint);
    process.removeListener("SIGTERM", state.signalHandlers.sigterm);
    state.signalHandlers = null;
}

function open() {
    if (state.opened) return;
    const rc = symbols.gui_open();
    if (rc !== 0) {
        throw new Error(`gui_open failed with status ${rc}`);
    }
    state.opened = true;
}

function teardown() {
    detachSignals();
    if (state.source) {
        state.source.unregister();
        state.source = null;
    }
    for (const dlg of Array.from(state.dialogs)) {
        if (!dlg.destroyed) {
            try {
                dlg.destroy();
            } catch {
                // Already destroyed or hidden by OS.
            }
        }
    }
    state.dialogs.clear();
    state.byHandle.clear();
    state.closures.clear();
    state.messages.clear();
    state.nextClosureId = -1;

    if (state.dispatchCallback) {
        symbols.gui_dispatch(null);
        state.dispatchCallback.close();
        state.dispatchCallback = null;
    }
    if (state.opened) {
        symbols.gui_close();
        state.opened = false;
    }
}

function close() {
    if (state.running) {
        quit(0);
        return;
    }
    teardown();
}

function quit(code) {
    const exitCode = code === undefined ? 0 : code;
    if (state.inDispatch) {
        // Defer teardown until the active C -> JS dispatcher frame unwinds.
        setImmediate(() => quit(exitCode));
        return;
    }
    if (!state.running) {
        if (state.opened) teardown();
        return;
    }
    state.running = false;
    teardown();

    const resolve = state.resolve;
    state.resolve = null;
    if (resolve) resolve(exitCode);
}

function run(options) {
    open();
    if (state.running) return Promise.resolve(0);

    const opts = options || {};
    state.quitOnLastWindow = opts.quitOnLastWindow !== false;
    state.running = true;

    if (opts.handleSignals !== false) {
        const sigint = () => quit(0);
        const sigterm = () => quit(0);
        state.signalHandlers = { sigint, sigterm };
        process.on("SIGINT", sigint);
        process.on("SIGTERM", sigterm);
    }

    const loop = require("onde:loop");
    state.source = loop.register({
        wait: (ms, waker, signal) =>
            symbols.gui_wait_until(ms, BigInt(waker), BigInt(signal)) !== 0,
        drain: (budget) => {
            symbols.gui_drain(budget);
        },
    });

    return new Promise((resolve) => {
        state.resolve = resolve;
    });
}

module.exports = {
    state,
    handleKey,
    open,
    close,
    run,
    quit,
    setDispatch,
    registerDefaultClose,
    attachEvent,
    detachEvent,
    forgetElement,
};
