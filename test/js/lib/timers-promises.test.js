"use strict";

// Runtime-agnostic self-check for `timers/promises` (js/lib/timers-promises.js).
//
// The module is resolved by name, so the same file exercises Node's implementation under `node`
// and onde's embedded one under onde (`test/js/run.sh` runs both and compares only pass/fail).
//
// The liveness checks (`ref: false`, clearing on `break`/abort) run in a child process launched
// with `-e`: the only observable difference between a refed and an unrefed timer is whether the
// event loop stays alive, and a loop that is wrongly kept alive must fail here instead of hanging
// the suite. A single unrefed watchdog turns such a leak into an exit code if anything in-process
// ever lingers.

const { spawn } = require("child_process");

let passed = 0;
let failed = 0;
const failures = [];

function record(condition, detail) {
    if (condition) {
        passed += 1;
    } else {
        failed += 1;
        failures.push(detail);
    }
}

function ok(value, message) {
    record(Boolean(value), `${message} (expected truthy, got ${String(value)})`);
}

function eq(actual, expected, message) {
    record(actual === expected, `${message} (expected ${String(expected)}, got ${String(actual)})`);
}

function deepEq(actual, expected, message) {
    let same;
    try {
        same = JSON.stringify(actual) === JSON.stringify(expected);
    } catch (_) {
        same = false;
    }
    record(
        same,
        `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
    );
}

function throwsCode(fn, code, message) {
    let caught = null;
    try {
        fn();
    } catch (error) {
        caught = error;
    }
    record(
        caught !== null && caught !== undefined && caught.code === code,
        `${message} (expected ${code}, caught ${caught && caught.code})`,
    );
}

async function rejectionOf(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    return null;
}

async function rejectsCode(promise, code, message) {
    const caught = await rejectionOf(promise);
    record(
        caught !== null && caught !== undefined && caught.code === code,
        `${message} (expected ${code}, caught ${caught && caught.code})`,
    );
}

const timerPromises = require("timers/promises");
const { setTimeout, setImmediate, setInterval, scheduler } = timerPromises;

// A leaked refed handle would keep the loop alive after `finish`; the watchdog still fires because
// the loop is running, and fails the run instead of hanging the suite.
const watchdog = globalThis.setTimeout(() => {
    console.log("timers-promises: watchdog fired — a timer was never cleared");
    process.exit(1);
}, 15000);
if (watchdog !== null && typeof watchdog === "object" && typeof watchdog.unref === "function") {
    watchdog.unref();
}

/// Run `source` in a child of this runtime; resolve what happened, never hang.
function runChild(source, limitMs) {
    return new Promise((resolve) => {
        const started = Date.now();
        let settled = false;
        let timer = null;
        const child = spawn(process.execPath, ["-e", source], { stdio: "ignore" });
        timer = globalThis.setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
                child.kill();
            } catch (_) {
                // The failure is already the timeout.
            }
            resolve({ timedOut: true, code: null, elapsed: Date.now() - started });
        }, limitMs);
        child.on("exit", (code) => {
            if (settled) return;
            settled = true;
            globalThis.clearTimeout(timer);
            resolve({ timedOut: false, code, elapsed: Date.now() - started });
        });
        child.on("error", (error) => {
            if (settled) return;
            settled = true;
            globalThis.clearTimeout(timer);
            resolve({ timedOut: false, code: null, error });
        });
    });
}

function checkExit(label, result, expectedCode) {
    record(
        !result.timedOut && result.code === expectedCode,
        `${label} (timed out: ${result.timedOut}, code: ${String(result.code)}, ${result.elapsed}ms)`,
    );
}

// --- exports and registration ----------------------------------------------------------------

function shapeChecks() {
    eq(typeof setTimeout, "function", "exports setTimeout");
    eq(typeof setImmediate, "function", "exports setImmediate");
    eq(typeof setInterval, "function", "exports setInterval");
    eq(typeof scheduler, "object", "exports scheduler");
    eq(typeof scheduler.wait, "function", "scheduler.wait is a method");
    eq(typeof scheduler.yield, "function", "scheduler.yield is a method");

    const Module = require("module");
    ok(
        Module.builtinModules.includes("timers/promises"),
        "module.builtinModules lists timers/promises",
    );
    ok(Module.isBuiltin("timers/promises"), "Module.isBuiltin('timers/promises')");
    ok(Module.isBuiltin("node:timers/promises"), "Module.isBuiltin('node:timers/promises')");
}

// --- one-shot timers -------------------------------------------------------------------------

async function timeoutChecks() {
    const started = Date.now();
    const value = await setTimeout(20, "payload");
    eq(value, "payload", "setTimeout resolves the value");
    ok(Date.now() - started >= 10, "setTimeout waited before resolving");

    const order = [];
    await Promise.all([
        setTimeout(30, "slow").then((result) => order.push(result)),
        setTimeout(5, "fast").then((result) => order.push(result)),
    ]);
    deepEq(order, ["fast", "slow"], "setTimeout resolves in delay order");

    eq(await setTimeout(1), undefined, "setTimeout without a value resolves undefined");

    let afterSynchronousCode = false;
    const immediate = setImmediate("immediate-value").then((result) => {
        ok(afterSynchronousCode, "setImmediate resolves after synchronous code");
        return result;
    });
    afterSynchronousCode = true;
    eq(await immediate, "immediate-value", "setImmediate resolves the value");
}

// --- interval iterator -----------------------------------------------------------------------

async function intervalChecks() {
    const iterable = setInterval(5, "tick");
    eq(typeof iterable[Symbol.asyncIterator], "function", "setInterval is async iterable");
    const iterator = iterable[Symbol.asyncIterator]();
    eq(iterator[Symbol.asyncIterator](), iterator, "the iterable is its own iterator");

    const first = await iterator.next();
    eq(first.done, false, "the first interval result is not done");
    eq(first.value, "tick", "the first interval value");
    const second = await iterator.next();
    eq(second.value, "tick", "the second interval value");
    const finished = await iterator.return();
    eq(finished.done, true, "return() finishes the iterator");

    const seen = [];
    for await (const value of setInterval(5, "loop")) {
        seen.push(value);
        if (seen.length === 3) break;
    }
    deepEq(seen, ["loop", "loop", "loop"], "for await yields once per tick until break");
}

// --- aborts ----------------------------------------------------------------------------------

async function abortChecks() {
    const controller = new AbortController();
    const pending = setTimeout(5000, "never", { signal: controller.signal });
    controller.abort();
    const aborted = await rejectionOf(pending);
    ok(aborted !== null, "an aborted setTimeout rejects");
    eq(aborted && aborted.name, "AbortError", "aborted setTimeout rejects with AbortError");
    eq(aborted && aborted.code, "ABORT_ERR", "aborted setTimeout rejects with ABORT_ERR");

    const preAborted = await rejectionOf(
        setTimeout(5000, "never", { signal: AbortSignal.abort("boom") }),
    );
    eq(preAborted && preAborted.code, "ABORT_ERR", "an already-aborted signal rejects immediately");
    eq(preAborted && preAborted.cause, "boom", "the abort reason is kept as the cause");

    const immediateController = new AbortController();
    const immediate = setImmediate("never", { signal: immediateController.signal });
    immediateController.abort();
    const immediateError = await rejectionOf(immediate);
    eq(immediateError && immediateError.name, "AbortError", "an aborted setImmediate rejects");

    const intervalController = new AbortController();
    const iterator = setInterval(1000, "never", {
        signal: intervalController.signal,
    })[Symbol.asyncIterator]();
    const next = iterator.next();
    intervalController.abort();
    const intervalError = await rejectionOf(next);
    eq(intervalError && intervalError.name, "AbortError", "aborting while awaiting a tick rejects");

    const abortedInterval = await rejectionOf(
        setInterval(1, "never", { signal: AbortSignal.abort() })[Symbol.asyncIterator]().next(),
    );
    eq(abortedInterval && abortedInterval.code, "ABORT_ERR", "a pre-aborted interval rejects");
}

// --- validation ------------------------------------------------------------------------------

async function validationChecks() {
    await rejectsCode(setTimeout("1"), "ERR_INVALID_ARG_TYPE", "setTimeout rejects a string delay");
    await rejectsCode(
        setTimeout(1, "v", "nope"),
        "ERR_INVALID_ARG_TYPE",
        "setTimeout rejects bad options",
    );
    await rejectsCode(
        setTimeout(1, "v", { ref: 1 }),
        "ERR_INVALID_ARG_TYPE",
        "setTimeout rejects bad ref",
    );
    await rejectsCode(
        setTimeout(1, "v", { signal: 1 }),
        "ERR_INVALID_ARG_TYPE",
        "setTimeout rejects a non-signal",
    );
    await rejectsCode(
        setImmediate("v", { ref: "yes" }),
        "ERR_INVALID_ARG_TYPE",
        "setImmediate rejects bad ref",
    );
    await rejectsCode(
        setInterval(1, "v", { ref: null })[Symbol.asyncIterator]().next(),
        "ERR_INVALID_ARG_TYPE",
        "setInterval rejects bad ref on first next()",
    );
    throwsCode(
        () => new scheduler.constructor(),
        "ERR_ILLEGAL_CONSTRUCTOR",
        "scheduler is not newable",
    );
    throwsCode(
        () => scheduler.wait.call({}, 1),
        "ERR_INVALID_THIS",
        "scheduler.wait checks its this",
    );
    throwsCode(
        () => scheduler.yield.call({}),
        "ERR_INVALID_THIS",
        "scheduler.yield checks its this",
    );
}

// --- scheduler -------------------------------------------------------------------------------

async function schedulerChecks() {
    const waitedFrom = Date.now();
    eq(await scheduler.wait(15), undefined, "scheduler.wait resolves undefined");
    ok(Date.now() - waitedFrom >= 10, "scheduler.wait waited");

    let timerRan = false;
    const timer = globalThis.setTimeout(() => {
        timerRan = true;
    }, 5);
    await scheduler.wait(30);
    ok(timerRan, "scheduler.wait lets earlier timers run");
    globalThis.clearTimeout(timer);

    const order = [];
    const yielded = scheduler.yield().then(() => order.push("yield"));
    Promise.resolve().then(() => order.push("microtask"));
    await yielded;
    deepEq(order, ["microtask", "yield"], "scheduler.yield resolves on a later turn");

    const controller = new AbortController();
    const waiting = scheduler.wait(1e6, { signal: controller.signal });
    controller.abort();
    const error = await rejectionOf(waiting);
    eq(error && error.code, "ABORT_ERR", "scheduler.wait is abortable");
    eq(error && error.message, "The operation was aborted", "scheduler.wait abort message");
}

// --- ESM namespace ---------------------------------------------------------------------------

async function esmChecks() {
    const namespace = await import("timers/promises");
    eq(typeof namespace.setTimeout, "function", "the ESM namespace exports setTimeout");
    eq(namespace.setTimeout, setTimeout, "the ESM namespace is the same function");
    eq(typeof namespace.default.scheduler, "object", "the ESM default is the module namespace");
}

// --- loop liveness (child processes) ---------------------------------------------------------

async function livenessChecks() {
    const refFreeTimeout = `
        const { setTimeout } = require("timers/promises");
        setTimeout(5000, "late", { ref: false }).then(() => process.exit(3));
    `;
    const refFreeImmediate = `
        const { setImmediate } = require("timers/promises");
        setImmediate("late", { ref: false }).then(() => process.exit(3));
    `;
    const refFreeInterval = `
        const { setInterval } = require("timers/promises");
        setInterval(5000, "late", { ref: false })[Symbol.asyncIterator]().next();
    `;
    const breakClears = `
        const { setInterval } = require("timers/promises");
        (async () => {
            let count = 0;
            for await (const value of setInterval(10, "tick")) {
                if (++count === 2) break;
            }
        })();
    `;
    const abortClearsTimeout = `
        const { setTimeout } = require("timers/promises");
        const controller = new AbortController();
        setTimeout(5000, null, { signal: controller.signal }).catch(() => {});
        controller.abort();
    `;
    const abortClearsInterval = `
        const { setInterval } = require("timers/promises");
        const controller = new AbortController();
        (async () => {
            try {
                for await (const value of setInterval(10, "tick", { signal: controller.signal })) {
                    // consume until the abort
                }
            } catch (_) {
                // expected: AbortError
            }
        })();
        setTimeout(() => controller.abort(), 30);
    `;

    const results = await Promise.all([
        runChild(refFreeTimeout, 4000),
        runChild(refFreeImmediate, 4000),
        runChild(refFreeInterval, 4000),
        runChild(breakClears, 4000),
        runChild(abortClearsTimeout, 4000),
        runChild(abortClearsInterval, 4000),
    ]);
    const labels = [
        "an unrefed timeout does not keep the loop alive",
        "an unrefed immediate does not keep the loop alive",
        "an unrefed interval does not keep the loop alive",
        "break clears the interval",
        "abort clears the timeout",
        "abort clears the interval",
    ];
    for (let index = 0; index < results.length; index += 1) {
        checkExit(labels[index], results[index], 0);
    }
}

// --- runner ----------------------------------------------------------------------------------

async function run() {
    shapeChecks();
    await timeoutChecks();
    await intervalChecks();
    await abortChecks();
    await validationChecks();
    await schedulerChecks();
    await esmChecks();
    await livenessChecks();

    if (failed > 0) {
        console.log(`timers-promises: ${failed} failed, ${passed} passed`);
        for (const failure of failures) console.log(`  - ${failure}`);
        process.exitCode = 1;
        return;
    }
    console.log(`timers-promises: ok (${passed} assertions)`);
}

run().catch((error) => {
    console.log(`timers-promises: crashed: ${error && error.stack ? error.stack : String(error)}`);
    process.exitCode = 1;
});
