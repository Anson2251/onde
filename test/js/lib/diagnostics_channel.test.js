"use strict";

// Differential self-check for `diagnostics_channel`. Runs under `node` (the native module) and
// under onde (the vendored dc-browser build adapted by js/lib/diagnostics_channel.js); both must
// print the same transcript.
//
// Error text is not asserted across the two implementations; codes and classes are, because those
// are what callers switch on.

const assert = require("assert");
const dc = require("diagnostics_channel");
const { AsyncLocalStorage } = require("async_hooks");

let passed = 0;
let failed = 0;
const failures = [];

function within(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
        Promise.resolve(promise).then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

async function test(name, body) {
    try {
        await within(body(), 2000);
        passed += 1;
    } catch (error) {
        failed += 1;
        failures.push(`${name}: ${error && error.message ? error.message : String(error)}`);
    }
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

function codeOf(fn) {
    try {
        fn();
        return "no-throw";
    } catch (error) {
        return error.constructor.name + ":" + error.code;
    }
}

(async () => {
    await test("the module surface is Node's six names", () => {
        for (const name of [
            "Channel",
            "channel",
            "hasSubscribers",
            "subscribe",
            "tracingChannel",
            "unsubscribe",
        ]) {
            assert.strictEqual(typeof dc[name], "function", name);
        }
    });

    await test("channels are registry singletons", () => {
        const channel = dc.channel("registry");
        assert.strictEqual(channel, dc.channel("registry"));
        assert.strictEqual(channel.name, "registry");
        assert.strictEqual(dc.channel(""), dc.channel(""));
        const symbol = Symbol("symbolic");
        assert.strictEqual(dc.channel(symbol), dc.channel(symbol));
    });

    await test("invalid channel names raise ERR_INVALID_ARG_TYPE", () => {
        assert.strictEqual(
            codeOf(() => dc.channel(1)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        assert.strictEqual(
            codeOf(() => dc.channel()),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        assert.strictEqual(
            codeOf(() => dc.channel(null)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
    });

    await test("subscribe validates the subscription", () => {
        assert.strictEqual(
            codeOf(() => dc.channel("validate").subscribe(1)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        assert.strictEqual(
            codeOf(() => dc.subscribe("validate", 1)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        assert.strictEqual(dc.channel("validate").unsubscribe(1), false);
        assert.strictEqual(dc.unsubscribe("validate", 1), false);
    });

    await test("publish reaches subscribers with the channel name", () => {
        const channel = dc.channel("publish");
        const seen = [];
        function onMessage(message, name) {
            seen.push([message, name]);
        }
        dc.subscribe("publish", onMessage);
        assert.strictEqual(channel.hasSubscribers, true);
        assert.strictEqual(dc.hasSubscribers("publish"), true);
        channel.publish({ id: 1 });
        assert.deepStrictEqual(seen, [[{ id: 1 }, "publish"]]);
        assert.strictEqual(dc.unsubscribe("publish", onMessage), true);
        assert.strictEqual(dc.unsubscribe("publish", onMessage), false);
        assert.strictEqual(channel.hasSubscribers, false);
    });

    await test("subscribing during publish does not affect that publish", () => {
        const channel = dc.channel("snapshot");
        const seen = [];
        const late = () => seen.push("late");
        channel.subscribe(() => {
            seen.push("first");
            channel.subscribe(late);
        });
        channel.publish(0);
        assert.deepStrictEqual(seen, ["first"]);
        channel.publish(0);
        assert.deepStrictEqual(seen, ["first", "first", "late"]);
        channel.unsubscribe(late);
    });

    await test("a throwing subscriber is reported as uncaught and the publish continues", async () => {
        const channel = dc.channel("throwing");
        const uncaught = [];
        const seen = [];
        const onUncaught = (error) => uncaught.push(error.message);
        channel.subscribe(() => {
            throw new Error("subscriber-boom");
        });
        channel.subscribe(() => seen.push("after"));
        process.on("uncaughtException", onUncaught);
        try {
            channel.publish({});
            await tick(25);
        } finally {
            process.removeListener("uncaughtException", onUncaught);
        }
        assert.deepStrictEqual(seen, ["after"]);
        assert.deepStrictEqual(uncaught, ["subscriber-boom"]);
    });

    await test("bindStore and runStores scope the message", () => {
        const channel = dc.channel("store");
        const storage = new AsyncLocalStorage();
        channel.bindStore(storage);
        try {
            assert.deepStrictEqual(
                channel.runStores({ id: 7 }, () => storage.getStore()),
                { id: 7 },
            );
        } finally {
            assert.strictEqual(channel.unbindStore(storage), true);
            assert.strictEqual(channel.unbindStore(storage), false);
        }
    });

    await test("runStores applies the transform", () => {
        const channel = dc.channel("transform");
        const storage = new AsyncLocalStorage();
        channel.bindStore(storage, (message) => message.value);
        try {
            assert.strictEqual(
                channel.runStores({ value: 9 }, () => storage.getStore()),
                9,
            );
        } finally {
            channel.unbindStore(storage);
        }
    });

    await test("tracingChannel names its five channels", () => {
        const tracing = dc.tracingChannel("names");
        assert.strictEqual(tracing.start.name, "tracing:names:start");
        assert.strictEqual(tracing.end.name, "tracing:names:end");
        assert.strictEqual(tracing.asyncStart.name, "tracing:names:asyncStart");
        assert.strictEqual(tracing.asyncEnd.name, "tracing:names:asyncEnd");
        assert.strictEqual(tracing.error.name, "tracing:names:error");
    });

    await test("traceSync publishes start and end", () => {
        const tracing = dc.tracingChannel("sync");
        const events = [];
        tracing.subscribe({
            start: (context) => events.push("start:" + context.id),
            end: (context) => events.push("end:" + context.result),
        });
        const result = tracing.traceSync((a, b) => a + b, { id: 1 }, null, 2, 3);
        assert.strictEqual(result, 5);
        assert.deepStrictEqual(events, ["start:1", "end:5"]);
    });

    await test("traceSync publishes the error and rethrows", () => {
        const tracing = dc.tracingChannel("sync-error");
        const events = [];
        tracing.subscribe({
            start: () => events.push("start"),
            end: (context) => events.push("end:" + context.result),
            error: (context) => events.push("error:" + context.error.message),
        });
        assert.throws(
            () =>
                tracing.traceSync(
                    () => {
                        throw new Error("sync-boom");
                    },
                    { id: 2 },
                ),
            /sync-boom/,
        );
        assert.deepStrictEqual(events, ["start", "error:sync-boom", "end:undefined"]);
    });

    await test("tracePromise publishes end before the async events", async () => {
        const tracing = dc.tracingChannel("promise");
        const events = [];
        tracing.subscribe({
            start: () => events.push("start"),
            end: () => events.push("end"),
            asyncStart: (context) => events.push("asyncStart:" + context.result),
            asyncEnd: (context) => events.push("asyncEnd:" + context.result),
        });
        const result = await tracing.tracePromise(async () => "done", { id: 3 });
        await tick();
        assert.strictEqual(result, "done");
        assert.deepStrictEqual(events, ["start", "end", "asyncStart:done", "asyncEnd:done"]);
    });

    await test("tracePromise publishes the rejection reason", async () => {
        const tracing = dc.tracingChannel("promise-error");
        const events = [];
        tracing.subscribe({
            start: () => events.push("start"),
            end: () => events.push("end"),
            asyncStart: () => events.push("asyncStart"),
            asyncEnd: () => events.push("asyncEnd"),
            error: (context) => events.push("error:" + context.error.message),
        });
        await assert.rejects(
            tracing.tracePromise(
                async () => {
                    throw new Error("promise-boom");
                },
                { id: 4 },
            ),
            /promise-boom/,
        );
        await tick();
        assert.deepStrictEqual(events, [
            "start",
            "end",
            "error:promise-boom",
            "asyncStart",
            "asyncEnd",
        ]);
    });

    await test("traceCallback wraps the callback in place", async () => {
        const tracing = dc.tracingChannel("callback");
        const events = [];
        tracing.subscribe({
            start: () => events.push("start"),
            end: (context) => events.push("end:" + context.result),
            asyncStart: (context) => events.push("asyncStart:" + context.result),
            asyncEnd: (context) => events.push("asyncEnd:" + context.result),
        });
        const result = await new Promise((resolve, reject) => {
            tracing.traceCallback(
                (a, b, callback) => {
                    callback(null, a + b);
                },
                -1,
                { id: 5 },
                null,
                2,
                3,
                (error, value) => {
                    if (error) reject(error);
                    else resolve(value);
                },
            );
        });
        await tick();
        assert.strictEqual(result, 5);
        assert.deepStrictEqual(events, ["start", "asyncStart:5", "asyncEnd:5", "end:5"]);
    });

    await test("traceCallback publishes a callback error", async () => {
        const tracing = dc.tracingChannel("callback-error");
        const events = [];
        tracing.subscribe({
            start: () => events.push("start"),
            end: () => events.push("end"),
            asyncStart: () => events.push("asyncStart"),
            asyncEnd: () => events.push("asyncEnd"),
            error: (context) => events.push("error:" + context.error.message),
        });
        await new Promise((resolve) => {
            tracing.traceCallback(
                (callback) => callback(new Error("callback-boom")),
                -1,
                { id: 6 },
                null,
                (error) => {
                    assert.match(error.message, /callback-boom/);
                    resolve();
                },
            );
        });
        await tick();
        assert.deepStrictEqual(events, [
            "start",
            "error:callback-boom",
            "asyncStart",
            "asyncEnd",
            "end",
        ]);
    });

    await test("tracingChannel validates its argument", () => {
        assert.strictEqual(
            codeOf(() => dc.tracingChannel(1)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        assert.strictEqual(
            codeOf(() => dc.tracingChannel(undefined)),
            "TypeError:ERR_INVALID_ARG_TYPE",
        );
        // Node's null and partial-object paths are plain TypeErrors with no code.
        assert.strictEqual(
            codeOf(() => dc.tracingChannel(null)),
            "TypeError:undefined",
        );
        assert.strictEqual(
            codeOf(() => dc.tracingChannel({})),
            "TypeError:undefined",
        );
    });

    for (const failure of failures) console.log(`not ok ${failure}`);
    console.log(`diagnostics-channel: ${passed} passed, ${failed} failed`);
    process.exitCode = failed === 0 ? 0 : 1;
})().catch((error) => {
    console.log(`diagnostics-channel: crashed: ${error && error.stack ? error.stack : error}`);
    process.exitCode = 1;
});
