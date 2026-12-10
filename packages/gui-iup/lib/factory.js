"use strict";

// Dynamic keyed collection factory (`gui.factory`) for @onde/gui-iup (ADR-0017).
//
// Each item owns isolated state and a mounted VNode subtree inside a native container
// (vbox, hbox, grid, or tabs). List mutations (push, unshift, insert, remove, move,
// update, sync, clear) perform targeted native IUP child updates without re-rendering
// sibling items or the enclosing dialog.

const { symbols } = require("./binding");
const { open } = require("./events");
const widgets = require("./widgets");
const {
    mountNode,
    patchNode,
    destroyInst,
    insertChildAt,
    refreshContainer,
} = require("./declarative");

const CONTAINER_BUILDERS = {
    vbox: (props) => widgets.vbox([], props),
    hbox: (props) => widgets.hbox([], props),
    grid: (props) => widgets.grid([], props),
    tabs: (props) => widgets.tabs([], props),
};

function createContainer(kind, props) {
    const builder = CONTAINER_BUILDERS[kind];
    if (!builder) {
        const supported = Object.keys(CONTAINER_BUILDERS).join(", ");
        throw new TypeError(`Unknown factory container "${kind}" (supported: ${supported})`);
    }
    return builder(props);
}

class FactoryInstance {
    constructor(spec, options) {
        open();
        const opts = options || {};
        const containerKind = opts.container || spec.container || "vbox";
        const { container: _c, onOutput, ...containerProps } = opts;

        this._spec = spec;
        this._onOutput = onOutput || spec.onOutput || null;
        this._changeListeners = new Set();
        this._entries = []; // Array<{ key, state, inst, ctx }>
        this._byKey = new Map();
        this._nextAutoKey = 1;
        this._destroyed = false;
        this.element = createContainer(containerKind, { ...spec.props, ...containerProps });
    }

    get length() {
        return this._entries.length;
    }

    get items() {
        return this._entries.map((entry) => entry.state);
    }

    keys() {
        return this._entries.map((entry) => entry.key);
    }

    getAt(index) {
        const entry = this._entries[index];
        return entry ? entry.state : undefined;
    }

    getByKey(key) {
        const entry = this._byKey.get(key);
        return entry ? entry.state : undefined;
    }

    onChange(listener) {
        if (typeof listener !== "function") {
            throw new TypeError("onChange(listener) requires a function");
        }
        this._changeListeners.add(listener);
        return () => this._changeListeners.delete(listener);
    }

    _notifyChange() {
        if (this._changeListeners.size === 0) return;
        const snapshot = this.items;
        for (const fn of this._changeListeners) {
            fn(snapshot);
        }
    }

    _resolveKey(data) {
        if (typeof this._spec.key === "function") {
            const k = this._spec.key(data);
            if (k === undefined || k === null) {
                throw new TypeError("factory key(item) must return a non-nullish key");
            }
            return k;
        }
        return this._nextAutoKey++;
    }

    _makeEntry(data, forcedKey, initialIndex = -1) {
        const key = forcedKey !== undefined ? forcedKey : this._resolveKey(data);
        if (this._byKey.has(key)) {
            throw new Error(`Duplicate factory item key: ${String(key)}`);
        }

        const entry = { key, state: null, inst: null, ctx: null, _pendingIndex: initialIndex };
        const ctx = {
            key,
            index: () =>
                entry._pendingIndex !== -1 ? entry._pendingIndex : this._entries.indexOf(entry),
            send: (msg) => this._dispatchItem(entry, msg),
            emit: (output) => {
                if (this._onOutput) {
                    this._onOutput(output, { key, index: ctx.index(), item: entry.state });
                }
            },
            remove: () => this.removeByKey(key),
        };

        entry.ctx = ctx;
        entry.state = typeof this._spec.init === "function" ? this._spec.init(data, ctx) : data;
        entry.inst = mountNode(this._spec.view(entry.state, ctx));
        entry._pendingIndex = -1;
        return entry;
    }

    _dispatchItem(entry, msg) {
        if (this._destroyed || !this._byKey.has(entry.key)) return;
        if (typeof this._spec.update !== "function") return;

        const nextState = this._spec.update(entry.state, msg, entry.ctx);
        // Item may have called ctx.remove() inside update().
        if (!this._byKey.has(entry.key)) return;
        if (nextState !== undefined && !Object.is(nextState, entry.state)) {
            entry.state = nextState;
            this._reconcileEntry(entry);
            this._notifyChange();
        }
    }

    _reconcileEntry(entry) {
        const idx = this._entries.indexOf(entry);
        if (idx < 0) return;
        const nextVNode = this._spec.view(entry.state, entry.ctx);
        const patched = patchNode(entry.inst, nextVNode);
        if (patched !== entry.inst) {
            const parentHandle = this.element.handle;
            symbols.IupDetach(entry.inst.el.handle);
            destroyInst(entry.inst);
            entry.inst = patched;
            insertChildAt(parentHandle, entry.inst.el.handle, idx);
            refreshContainer(parentHandle);
        }
    }

    _assertAlive() {
        if (this._destroyed) {
            throw new Error("Cannot mutate a destroyed factory");
        }
    }

    insert(index, data) {
        this._assertAlive();
        const pos = Math.max(0, Math.min(index, this._entries.length));
        const entry = this._makeEntry(data, undefined, pos);
        this._entries.splice(pos, 0, entry);
        this._byKey.set(entry.key, entry);
        insertChildAt(this.element.handle, entry.inst.el.handle, pos);
        refreshContainer(this.element.handle);
        this._notifyChange();
        return entry.key;
    }

    push(...items) {
        this._assertAlive();
        const keys = [];
        for (const data of items) {
            const pos = this._entries.length;
            const entry = this._makeEntry(data, undefined, pos);
            this._entries.push(entry);
            this._byKey.set(entry.key, entry);
            insertChildAt(this.element.handle, entry.inst.el.handle, pos);
            keys.push(entry.key);
        }
        if (keys.length > 0) {
            refreshContainer(this.element.handle);
            this._notifyChange();
        }
        return keys.length === 1 ? keys[0] : keys;
    }

    unshift(...items) {
        this._assertAlive();
        const keys = [];
        for (let i = 0; i < items.length; i++) {
            const entry = this._makeEntry(items[i], undefined, i);
            this._entries.splice(i, 0, entry);
            this._byKey.set(entry.key, entry);
            insertChildAt(this.element.handle, entry.inst.el.handle, i);
            keys.push(entry.key);
        }
        if (keys.length > 0) {
            refreshContainer(this.element.handle);
            this._notifyChange();
        }
        return keys.length === 1 ? keys[0] : keys;
    }

    removeAt(index) {
        this._assertAlive();
        if (index < 0 || index >= this._entries.length) return false;
        const [entry] = this._entries.splice(index, 1);
        this._byKey.delete(entry.key);
        symbols.IupDetach(entry.inst.el.handle);
        destroyInst(entry.inst);
        refreshContainer(this.element.handle);
        this._notifyChange();
        return true;
    }

    removeByKey(key) {
        this._assertAlive();
        const entry = this._byKey.get(key);
        if (!entry) return false;
        const idx = this._entries.indexOf(entry);
        return this.removeAt(idx);
    }

    updateByKey(key, updater) {
        this._assertAlive();
        const entry = this._byKey.get(key);
        if (!entry) return false;
        const next = typeof updater === "function" ? updater(entry.state, entry.ctx) : updater;
        if (next !== undefined && !Object.is(next, entry.state)) {
            entry.state = next;
            this._reconcileEntry(entry);
            this._notifyChange();
        }
        return true;
    }

    updateAt(index, updater) {
        this._assertAlive();
        const entry = this._entries[index];
        if (!entry) return false;
        return this.updateByKey(entry.key, updater);
    }

    move(fromIndex, toIndex) {
        this._assertAlive();
        if (
            fromIndex < 0 ||
            fromIndex >= this._entries.length ||
            toIndex < 0 ||
            toIndex >= this._entries.length ||
            fromIndex === toIndex
        ) {
            return false;
        }
        const [entry] = this._entries.splice(fromIndex, 1);
        this._entries.splice(toIndex, 0, entry);
        symbols.IupDetach(entry.inst.el.handle);
        insertChildAt(this.element.handle, entry.inst.el.handle, toIndex);
        refreshContainer(this.element.handle);
        this._notifyChange();
        return true;
    }

    // Keyed reconciliation against a full array of items (adds new, patches existing,
    // removes absent, and reorders native widgets in place).
    sync(nextItems) {
        this._assertAlive();
        if (!Array.isArray(nextItems)) {
            throw new TypeError("factory.sync(items) requires an array");
        }
        if (typeof this._spec.key !== "function") {
            throw new TypeError(
                "factory.sync(items) requires a key(item) function in factory spec",
            );
        }

        const nextKeys = new Set();
        const planned = [];
        for (const data of nextItems) {
            const key = this._resolveKey(data);
            if (nextKeys.has(key)) {
                throw new Error(`Duplicate key in factory.sync(): ${String(key)}`);
            }
            nextKeys.add(key);
            planned.push({ key, data });
        }

        let changed = false;

        // 1. Remove entries no longer present.
        for (let i = this._entries.length - 1; i >= 0; i--) {
            const entry = this._entries[i];
            if (!nextKeys.has(entry.key)) {
                this._entries.splice(i, 1);
                this._byKey.delete(entry.key);
                symbols.IupDetach(entry.inst.el.handle);
                destroyInst(entry.inst);
                changed = true;
            }
        }

        // 2. Patch existing or mount new entries in target order.
        const parentHandle = this.element.handle;
        const nextEntries = [];
        for (let i = 0; i < planned.length; i++) {
            const { key, data } = planned[i];
            let entry = this._byKey.get(key);
            if (entry) {
                entry._pendingIndex = i;
                try {
                    const nextState =
                        typeof this._spec.syncItem === "function"
                            ? this._spec.syncItem(entry.state, data, entry.ctx)
                            : typeof this._spec.init === "function"
                              ? this._spec.init(data, entry.ctx)
                              : data;
                    if (!Object.is(nextState, entry.state)) {
                        entry.state = nextState;
                        const patched = patchNode(entry.inst, this._spec.view(entry.state, entry.ctx));
                        if (patched !== entry.inst) {
                            symbols.IupDetach(entry.inst.el.handle);
                            destroyInst(entry.inst);
                            entry.inst = patched;
                            insertChildAt(parentHandle, entry.inst.el.handle, i);
                        }
                        changed = true;
                    }
                } finally {
                    entry._pendingIndex = -1;
                }
                const currentAtPos = symbols.IupGetChild(parentHandle, i);
                if (
                    currentAtPos === null ||
                    currentAtPos.address !== entry.inst.el.handle.address
                ) {
                    symbols.IupDetach(entry.inst.el.handle);
                    insertChildAt(parentHandle, entry.inst.el.handle, i);
                    changed = true;
                }
            } else {
                entry = this._makeEntry(data, key, i);
                this._byKey.set(key, entry);
                insertChildAt(parentHandle, entry.inst.el.handle, i);
                changed = true;
            }
            nextEntries.push(entry);
        }

        this._entries = nextEntries;
        if (changed) {
            refreshContainer(parentHandle);
            this._notifyChange();
        }
    }

    clear() {
        this._assertAlive();
        if (this._entries.length === 0) return;
        for (const entry of this._entries) {
            symbols.IupDetach(entry.inst.el.handle);
            destroyInst(entry.inst);
        }
        this._entries = [];
        this._byKey.clear();
        refreshContainer(this.element.handle);
        this._notifyChange();
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        for (const entry of this._entries) {
            symbols.IupDetach(entry.inst.el.handle);
            destroyInst(entry.inst);
        }
        this._entries = [];
        this._byKey.clear();
        this._changeListeners.clear();
        if (!this.element.destroyed) {
            this.element.destroy();
        }
    }
}

function factory(spec) {
    if (!spec || typeof spec !== "object") {
        throw new TypeError("gui.factory(spec) requires a spec object");
    }
    if (typeof spec.view !== "function") {
        throw new TypeError("gui.factory(spec) requires a view(item, ctx) function");
    }

    return Object.freeze({
        mount(options) {
            return new FactoryInstance(spec, options);
        },
    });
}

module.exports = {
    factory,
    FactoryInstance,
};
