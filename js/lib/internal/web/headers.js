"use strict";

// WHATWG `Headers` (M11 WP4).
//
// Validation messages match Node/undici (`TypeError: Headers.<method>: "<val>" is an invalid
// header name/value.` with no `.code`). Iteration yields keys sorted lexicographically with
// `set-cookie` repeated in insertion order and all other duplicates comma-joined.

const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const kMap = Symbol("onde.headers.map");
const kSetCookies = Symbol("onde.headers.setCookies");
const kGuard = Symbol("onde.headers.guard");

function normalizeHeaderValue(method, rawValue) {
    const str = `${rawValue}`;
    for (let i = 0; i < str.length; i += 1) {
        const code = str.charCodeAt(i);
        if (code === 0x00 || code === 0x0a || code === 0x0d || code > 0xff) {
            throw new TypeError(`Headers.${method}: "${str}" is an invalid header value.`);
        }
    }
    // Trim leading/trailing HTTP whitespace (HTAB, SP).
    return str.replace(/^[ \t]+|[ \t]+$/g, "");
}

function normalizeHeaderName(method, rawName) {
    const str = `${rawName}`;
    if (str.length === 0 || !TOKEN_RE.test(str)) {
        throw new TypeError(`Headers.${method}: "${str}" is an invalid header name.`);
    }
    return str.toLowerCase();
}

function checkImmutable(headers, method) {
    if (headers[kGuard] === "immutable") {
        throw new TypeError(`Headers.${method}: Headers are immutable.`);
    }
}

function fillHeaders(headers, init) {
    if (init === undefined || init === null) return;
    if (init instanceof Headers) {
        for (const [key, value] of init[kMap]) {
            headers.append(key, value);
        }
        for (let i = 0; i < init[kSetCookies].length; i += 1) {
            headers.append("set-cookie", init[kSetCookies][i]);
        }
        return;
    }
    if (typeof init !== "object") {
        throw new TypeError("Headers constructor: init must be an object.");
    }
    if (typeof init[Symbol.iterator] === "function") {
        for (const pair of init) {
            if (
                pair === null ||
                typeof pair !== "object" ||
                typeof pair[Symbol.iterator] !== "function"
            ) {
                throw new TypeError("Headers constructor: sequence element is not iterable.");
            }
            const items = Array.from(pair);
            if (items.length !== 2) {
                throw new TypeError(
                    `Headers constructor: expected tuple of length 2, received ${items.length}.`,
                );
            }
            headers.append(items[0], items[1]);
        }
        return;
    }
    const keys = Object.keys(init);
    for (let i = 0; i < keys.length; i += 1) {
        headers.append(keys[i], init[keys[i]]);
    }
}

class Headers {
    constructor(init = undefined) {
        this[kMap] = new Map();
        this[kSetCookies] = [];
        this[kGuard] = "none";
        if (init !== undefined) {
            fillHeaders(this, init);
        }
    }

    append(name, value) {
        if (arguments.length < 2) {
            throw new TypeError(
                `Headers.append: 2 arguments required, but only ${arguments.length} present.`,
            );
        }
        checkImmutable(this, "append");
        const key = normalizeHeaderName("append", name);
        const val = normalizeHeaderValue("append", value);
        if (key === "set-cookie") {
            this[kSetCookies].push(val);
            return;
        }
        const existing = this[kMap].get(key);
        this[kMap].set(key, existing === undefined ? val : `${existing}, ${val}`);
    }

    delete(name) {
        if (arguments.length < 1) {
            throw new TypeError("Headers.delete: 1 argument required, but only 0 present.");
        }
        checkImmutable(this, "delete");
        const key = normalizeHeaderName("delete", name);
        if (key === "set-cookie") {
            this[kSetCookies].length = 0;
        } else {
            this[kMap].delete(key);
        }
    }

    get(name) {
        if (arguments.length < 1) {
            throw new TypeError("Headers.get: 1 argument required, but only 0 present.");
        }
        const key = normalizeHeaderName("get", name);
        if (key === "set-cookie") {
            return this[kSetCookies].length === 0 ? null : this[kSetCookies].join(", ");
        }
        const val = this[kMap].get(key);
        return val === undefined ? null : val;
    }

    getSetCookie() {
        return this[kSetCookies].slice();
    }

    has(name) {
        if (arguments.length < 1) {
            throw new TypeError("Headers.has: 1 argument required, but only 0 present.");
        }
        const key = normalizeHeaderName("has", name);
        if (key === "set-cookie") return this[kSetCookies].length > 0;
        return this[kMap].has(key);
    }

    set(name, value) {
        if (arguments.length < 2) {
            throw new TypeError(
                `Headers.set: 2 arguments required, but only ${arguments.length} present.`,
            );
        }
        checkImmutable(this, "set");
        const key = normalizeHeaderName("set", name);
        const val = normalizeHeaderValue("set", value);
        if (key === "set-cookie") {
            this[kSetCookies] = [val];
            return;
        }
        this[kMap].set(key, val);
    }

    _sortedPairs() {
        const keys = Array.from(this[kMap].keys());
        if (this[kSetCookies].length > 0) keys.push("set-cookie");
        keys.sort();
        const pairs = [];
        for (let i = 0; i < keys.length; i += 1) {
            const key = keys[i];
            if (key === "set-cookie") {
                for (let j = 0; j < this[kSetCookies].length; j += 1) {
                    pairs.push(["set-cookie", this[kSetCookies][j]]);
                }
            } else {
                pairs.push([key, this[kMap].get(key)]);
            }
        }
        return pairs;
    }

    *entries() {
        const pairs = this._sortedPairs();
        for (let i = 0; i < pairs.length; i += 1) {
            yield pairs[i];
        }
    }

    *keys() {
        const pairs = this._sortedPairs();
        for (let i = 0; i < pairs.length; i += 1) {
            yield pairs[i][0];
        }
    }

    *values() {
        const pairs = this._sortedPairs();
        for (let i = 0; i < pairs.length; i += 1) {
            yield pairs[i][1];
        }
    }

    forEach(callback, thisArg) {
        if (typeof callback !== "function") {
            throw new TypeError("Headers.forEach: callback must be a function.");
        }
        const pairs = this._sortedPairs();
        for (let i = 0; i < pairs.length; i += 1) {
            callback.call(thisArg, pairs[i][1], pairs[i][0], this);
        }
    }

    [Symbol.iterator]() {
        return this.entries();
    }

    get [Symbol.toStringTag]() {
        return "Headers";
    }
}

function setHeadersGuard(headers, guard) {
    headers[kGuard] = guard;
}

function createImmutableHeaders(init) {
    const h = new Headers(init);
    h[kGuard] = "immutable";
    return h;
}

module.exports = {
    Headers,
    setHeadersGuard,
    createImmutableHeaders,
};
