"use strict";

// `onde:loop` — loop sources (ADR-0014).
//
// A source is a descriptor the reactor polls beside its own completion channel, or a `wait` that
// owns the thread's sleep. `wait(ms, fd, signal)` receives the deadline (-1 for none), the read end
// of the runtime's waker, and the write end: a native callback that queues an event during the wait
// writes one byte to `signal`, which cuts the wait short. When something is queued, `drain` runs as
// a completion turn: it must not block, and it must empty the queue it fronts.
//
// The blocking shape (`wait`) is deliberately not exposed yet. A source that owns the thread's
// sleep needs the reactor to call back into JavaScript between turns, which is WP2b.

const host = globalThis.__ln_host;
const loopHost = host === undefined || host === null ? undefined : host.loop;
if (loopHost === undefined || loopHost === null) {
    throw new Error("onde:loop is not available in this build");
}

const { invalidArgType, invalidArgValue } = require("./internal/errors.js");

function register(options) {
    const spec = options === undefined ? {} : options;
    if (typeof spec !== "object" || spec === null) {
        throw invalidArgType("options", "object", spec);
    }
    const blocking = typeof spec.wait === "function";
    if (!blocking && (!Number.isInteger(spec.fd) || spec.fd < 0)) {
        throw invalidArgValue("fd", spec.fd, "must be a non-negative integer descriptor");
    }
    if (typeof spec.drain !== "function") {
        throw invalidArgType("drain", "function", spec.drain);
    }
    if (spec.wait !== undefined && typeof spec.wait !== "function") {
        throw invalidArgType("wait", "function", spec.wait);
    }

    // A source refs the loop by default: a window keeps the process alive. `ref: false` is for a
    // watcher that must not hold the loop open.
    let refed = spec.ref !== false;
    const id = loopHost.register(
        blocking ? -1 : spec.fd,
        spec.drain,
        blocking ? spec.wait : null,
        refed,
    );

    return {
        id,
        unregister() {
            return loopHost.unregister(id);
        },
        ref() {
            refed = loopHost.setRef(id, true);
            return refed;
        },
        unref() {
            const changed = loopHost.setRef(id, false);
            if (changed) refed = false;
            return refed;
        },
        get refed() {
            return refed;
        },
    };
}

/// Wake the loop with no completion attached, for a source that has queued work of its own.
function wake() {
    loopHost.wake();
}

module.exports = { register, wake };
