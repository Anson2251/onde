"use strict";

// `timers/promises` — the promise and async-iterator forms of the timer globals (Node 26).
//
// The scheduling primitives are already installed by `bootstrap.js`: `setTimeout`, `setInterval`,
// `setImmediate` and their `clear*` partners live on the global before any stdlib module loads, and
// the handles they return carry `ref()`/`unref()`. This module only adapts them, so there is one
// timer implementation underneath both surfaces:
//
//   * `setTimeout(delay, value, options)` resolves `value`; `options.signal` aborts the timer and
//     `options.ref: false` leaves it unrefed.
//   * `setImmediate(value, options)` is the same shape on the immediate primitive.
//   * `setInterval(delay, value, options)` is an async generator: one `value` per tick, buffered
//     when the consumer is slower than the interval (Node's semantics), cleared by `return()` or a
//     `break` in `for await`.
//   * `scheduler.wait(delay, options)` is `setTimeout(delay, undefined, options)`, and
//     `scheduler.yield()` resolves through `setImmediate`, so it really returns to the event loop
//     instead of resolving on the current microtask checkpoint.
//
// Validation follows Node where the wording is cheap to keep: a bad `delay`, `options`,
// `options.signal` or `options.ref` becomes `ERR_INVALID_ARG_TYPE`. `setTimeout` and
// `setImmediate` reject rather than throw because they return promises; `setInterval` is an async
// generator, so its validation surfaces on the first `next()` like Node's.

const { abortError, coded, invalidArgType, invalidPropertyType } = require("./internal/errors.js");

// Node's `kEmptyObject`: one shared frozen default keeps the destructuring below total.
const kEmptyObject = Object.freeze({});

const kScheduler = Symbol("kScheduler");

// --- validation ------------------------------------------------------------------------------

function validateDelay(delay) {
    // Node's `validateNumber`: only the type is checked, so `NaN` and `Infinity` are accepted and
    // the timer primitive clamps them to 1 ms.
    if (delay !== undefined && typeof delay !== "number") {
        throw invalidArgType("delay", "number", delay);
    }
}

function validateOptions(options) {
    // `validateObject` rejects `null`, primitives and arrays; functions are not objects either.
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
        throw invalidArgType("options", "object", options);
    }
}

function validateAbortSignal(signal) {
    // Node's check is structural (`'aborted' in signal`), which is what lets a DOM `AbortSignal`
    // and Node's own EventTarget-based one both pass.
    if (
        signal !== undefined &&
        (signal === null || typeof signal !== "object" || !("aborted" in signal))
    ) {
        throw invalidPropertyType("options.signal", "an instance of AbortSignal", signal);
    }
}

function validateRef(ref) {
    if (ref !== undefined && typeof ref !== "boolean") {
        throw invalidPropertyType("options.ref", "boolean", ref);
    }
}

/// Validate `options` and return the two fields both timer functions destructure.
function parseOptions(options) {
    validateOptions(options);
    const { signal, ref = true } = options;
    validateAbortSignal(signal);
    validateRef(ref);
    return { signal, ref };
}

// --- one-shot timers -------------------------------------------------------------------------

/// Build the promise for a one-shot timer or immediate.
///
/// `schedule` registers the callback and returns the runtime handle; `clear` cancels it. The abort
/// listener is removed on both settle paths so an aborted signal does not pin the handle, and the
/// timer is cleared before rejecting so an aborted wait does not keep the loop alive.
function timerPromise(value, signal, ref, schedule, clear) {
    return new Promise((resolve, reject) => {
        let onAbort;
        const handle = schedule(() => {
            if (signal !== undefined) signal.removeEventListener("abort", onAbort);
            resolve(value);
        });
        if (ref === false && handle !== null && typeof handle === "object") {
            if (typeof handle.unref === "function") handle.unref();
        }
        if (signal !== undefined) {
            onAbort = function () {
                clear(handle);
                signal.removeEventListener("abort", onAbort);
                reject(abortError(signal.reason));
            };
            signal.addEventListener("abort", onAbort);
        }
    });
}

function setTimeout(delay, value, options = kEmptyObject) {
    let parsed;
    try {
        validateDelay(delay);
        parsed = parseOptions(options);
    } catch (error) {
        return Promise.reject(error);
    }
    const { signal, ref } = parsed;
    if (signal !== undefined && signal.aborted) {
        return Promise.reject(abortError(signal.reason));
    }
    return timerPromise(
        value,
        signal,
        ref,
        (callback) => globalThis.setTimeout(callback, delay),
        (handle) => globalThis.clearTimeout(handle),
    );
}

function setImmediate(value, options = kEmptyObject) {
    let parsed;
    try {
        parsed = parseOptions(options);
    } catch (error) {
        return Promise.reject(error);
    }
    const { signal, ref } = parsed;
    if (signal !== undefined && signal.aborted) {
        return Promise.reject(abortError(signal.reason));
    }
    return timerPromise(
        value,
        signal,
        ref,
        (callback) => globalThis.setImmediate(callback),
        (handle) => globalThis.clearImmediate(handle),
    );
}

// --- interval iterator -----------------------------------------------------------------------

async function* setInterval(delay, value, options = kEmptyObject) {
    validateDelay(delay);
    const { signal, ref } = parseOptions(options);
    if (signal !== undefined && signal.aborted) throw abortError(signal.reason);

    let onCancel;
    let interval;
    try {
        // One `value` per elapsed tick. When the consumer is inside an `await` of its own, ticks
        // accumulate in `notYielded` and are handed over back-to-back: Node drops none.
        let notYielded = 0;
        let waiting = null; // `{ resolve, reject }` while the generator awaits a tick
        interval = globalThis.setInterval(() => {
            notYielded += 1;
            if (waiting !== null) {
                const settle = waiting;
                waiting = null;
                settle.resolve();
            }
        }, delay);
        if (ref === false && typeof interval.unref === "function") interval.unref();
        if (signal !== undefined) {
            onCancel = function () {
                globalThis.clearInterval(interval);
                if (waiting !== null) {
                    const settle = waiting;
                    waiting = null;
                    settle.reject(abortError(signal.reason));
                }
            };
            signal.addEventListener("abort", onCancel, { once: true });
        }

        // `aborted` is flipped by the signal's own abort listener, so it is deliberately not
        // modified here; the check at the top of each pass is what ends the generator.
        for (;;) {
            if (signal !== undefined && signal.aborted) break;
            if (notYielded === 0) {
                await new Promise((resolve, reject) => {
                    waiting = { resolve, reject };
                });
            }
            for (; notYielded > 0; notYielded -= 1) yield value;
        }
        // The loop only ends when an abort was observed; that is the rejection Node delivers.
        throw abortError(signal.reason);
    } finally {
        globalThis.clearInterval(interval);
        if (signal !== undefined && onCancel !== undefined) {
            signal.removeEventListener("abort", onCancel);
        }
    }
}

// --- scheduler -------------------------------------------------------------------------------

function invalidThis() {
    return coded(TypeError, "ERR_INVALID_THIS", 'Value of "this" must be of type Scheduler');
}

class Scheduler {
    constructor() {
        throw coded(TypeError, "ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
    }

    yield() {
        if (!this[kScheduler]) throw invalidThis();
        return setImmediate();
    }

    wait(delay, options) {
        if (!this[kScheduler]) throw invalidThis();
        return setTimeout(delay, undefined, options);
    }
}

// One real instance, built without running `Scheduler`'s throwing constructor: Node's `scheduler`
// is an object whose `constructor` is the class, so `new scheduler.constructor()` must throw.
const scheduler = Reflect.construct(
    function SchedulerInstance() {
        this[kScheduler] = true;
    },
    [],
    Scheduler,
);

module.exports = {
    setTimeout,
    setImmediate,
    setInterval,
    scheduler,
};
