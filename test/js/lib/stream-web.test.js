"use strict";

// Differential self-check for `stream/web`. Runs under `node` (the native implementation) and
// under onde (the vendored web-streams-polyfill build adapted by internal/web/streams.js). Both
// runs must print the same transcript, so nothing here asserts a message text: those are D92 and
// live in the onde-only surface test.
//
// No test framework: every case is a short promise, and the summary is the last line.

const assert = require("assert");
const {
    ByteLengthQueuingStrategy,
    CountQueuingStrategy,
    ReadableStream,
    TransformStream,
    WritableStream,
} = require("stream/web");

let passed = 0;
let failed = 0;
const failures = [];

// A hung stream must fail the suite instead of hanging CI: every case has a 2 s watchdog.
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

function rejects(promise, verify) {
    return promise.then(
        () => {
            throw new Error("expected a rejection");
        },
        (error) => {
            if (verify) verify(error);
            return error;
        },
    );
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

async function readAll(stream) {
    const reader = stream.getReader();
    const chunks = [];
    for (;;) {
        const result = await reader.read();
        if (result.done) return chunks;
        chunks.push(result.value);
    }
}

(async () => {
    await test("the 13 core exports are functions", () => {
        const names = [
            "ByteLengthQueuingStrategy",
            "CountQueuingStrategy",
            "ReadableByteStreamController",
            "ReadableStream",
            "ReadableStreamBYOBReader",
            "ReadableStreamBYOBRequest",
            "ReadableStreamDefaultController",
            "ReadableStreamDefaultReader",
            "TransformStream",
            "TransformStreamDefaultController",
            "WritableStream",
            "WritableStreamDefaultController",
            "WritableStreamDefaultWriter",
        ];
        for (const name of names) {
            assert.strictEqual(typeof require("stream/web")[name], "function", name);
        }
        assert.strictEqual(typeof ReadableStream.from, "function");
    });

    await test("default stream yields its chunks in order", async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue("a");
                controller.enqueue("b");
                controller.close();
            },
        });
        assert.deepStrictEqual(await readAll(stream), ["a", "b"]);
    });

    await test("a stream locks to one reader", async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.close();
            },
        });
        const reader = stream.getReader();
        await rejects(
            Promise.resolve().then(() => stream.getReader()),
            (error) => {
                assert(error instanceof TypeError);
            },
        );
        reader.releaseLock();
        await rejects(reader.read(), (error) => {
            assert(error instanceof TypeError);
        });
    });

    await test("close settles a pending read with done", async () => {
        let controller;
        const stream = new ReadableStream({
            start(c) {
                controller = c;
            },
        });
        const pending = stream.getReader().read();
        controller.close();
        assert.deepStrictEqual(await pending, { value: undefined, done: true });
    });

    await test("error rejects a pending read with the same error", async () => {
        let controller;
        const stream = new ReadableStream({
            start(c) {
                controller = c;
            },
        });
        const reader = stream.getReader();
        const pending = reader.read();
        const error = new RangeError("boom");
        controller.error(error);
        await rejects(pending, (thrown) => {
            assert.strictEqual(thrown, error);
        });
    });

    await test("byte streams read and detach a BYOB view", async () => {
        const stream = new ReadableStream({
            type: "bytes",
            start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3, 4]));
                controller.close();
            },
        });
        const reader = stream.getReader({ mode: "byob" });
        const view = new Uint8Array(4);
        const first = await reader.read(view);
        assert.deepStrictEqual(Array.from(first.value), [1, 2, 3, 4]);
        assert.strictEqual(view.byteLength, 0);
        const second = await reader.read(new Uint8Array(4));
        assert.strictEqual(second.done, true);
    });

    await test("a BYOB read honours min", async () => {
        const stream = new ReadableStream({
            type: "bytes",
            start(controller) {
                controller.enqueue(new Uint8Array([9, 8, 7]));
                controller.close();
            },
        });
        const reader = stream.getReader({ mode: "byob" });
        assert.deepStrictEqual(
            Array.from((await reader.read(new Uint8Array(4), { min: 3 })).value),
            [9, 8, 7],
        );
    });

    await test("autoAllocateChunkSize produces a default-reader chunk", async () => {
        const stream = new ReadableStream({
            type: "bytes",
            autoAllocateChunkSize: 8,
            pull(controller) {
                controller.byobRequest.respond(2);
                controller.close();
            },
        });
        const chunk = (await stream.getReader().read()).value;
        assert.strictEqual(chunk.byteLength, 2);
    });

    await test("a queuing strategy applies backpressure", async () => {
        let pulls = 0;
        let controller;
        const stream = new ReadableStream(
            {
                start(c) {
                    controller = c;
                },
                pull(c) {
                    pulls += 1;
                    if (pulls <= 3) c.enqueue(pulls);
                },
            },
            new CountQueuingStrategy({ highWaterMark: 2 }),
        );
        await tick();
        assert(pulls >= 2);
        const reader = stream.getReader();
        const got = [];
        for (let i = 0; i < 3; i += 1) got.push((await reader.read()).value);
        assert.deepStrictEqual(got, [1, 2, 3]);
        assert(pulls >= 3);
        assert(controller.desiredSize <= 2);
    });

    await test("tee sends every chunk to both branches", async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(1);
                controller.enqueue(2);
                controller.close();
            },
        });
        const [left, right] = stream.tee();
        assert.deepStrictEqual(await readAll(left), [1, 2]);
        assert.deepStrictEqual(await readAll(right), [1, 2]);
    });

    await test("tee cancels the source once both branches cancel", async () => {
        let canceled = 0;
        let reason;
        const stream = new ReadableStream({
            cancel(value) {
                canceled += 1;
                reason = value;
            },
        });
        const [left, right] = stream.tee();
        const leftCancel = left.cancel("a");
        await right.getReader().cancel("b");
        await leftCancel;
        assert.strictEqual(canceled, 1);
        assert.strictEqual(String(reason), "a,b");
    });

    await test("pipeTo forwards and closes the destination", async () => {
        const seen = [];
        let closed = false;
        const source = new ReadableStream({
            start(controller) {
                controller.enqueue("x");
                controller.enqueue("y");
                controller.close();
            },
        });
        const destination = new WritableStream({
            write(chunk) {
                seen.push(chunk);
            },
            close() {
                closed = true;
            },
        });
        await source.pipeTo(destination);
        assert.deepStrictEqual(seen, ["x", "y"]);
        assert.strictEqual(closed, true);
    });

    await test("pipeTo preventClose leaves the destination open", async () => {
        let closed = false;
        const source = new ReadableStream({
            start(controller) {
                controller.enqueue(1);
                controller.close();
            },
        });
        const destination = new WritableStream({
            write() {},
            close() {
                closed = true;
            },
        });
        await source.pipeTo(destination, { preventClose: true });
        await tick();
        assert.strictEqual(closed, false);
    });

    await test("a destination error cancels the source", async () => {
        let canceled = false;
        const source = new ReadableStream({
            start(controller) {
                controller.enqueue(1);
            },
            cancel() {
                canceled = true;
            },
        });
        const destination = new WritableStream({
            write() {
                throw new Error("sink");
            },
        });
        await rejects(source.pipeTo(destination), (error) => {
            assert.strictEqual(error.message, "sink");
        });
        assert.strictEqual(canceled, true);
    });

    await test("pipeTo abort rejects with the abort reason", async () => {
        const controller = new AbortController();
        const source = new ReadableStream({});
        const piped = source.pipeTo(new WritableStream({}), { signal: controller.signal });
        setTimeout(() => controller.abort(), 5);
        await rejects(piped, (error) => {
            assert.strictEqual(error.name, "AbortError");
            assert.strictEqual(error.code, 20);
        });
    });

    await test("pipeThrough runs transform and flush", async () => {
        const transform = new TransformStream({
            transform(chunk, controller) {
                controller.enqueue(chunk + "!");
            },
            flush(controller) {
                controller.enqueue("flush");
            },
        });
        const source = ReadableStream.from(["a", "b"]);
        assert.deepStrictEqual(await readAll(source.pipeThrough(transform)), ["a!", "b!", "flush"]);
    });

    await test("TransformStream applies writable backpressure", async () => {
        const transform = new TransformStream({
            transform(chunk, controller) {
                controller.enqueue(chunk);
            },
        });
        const writer = transform.writable.getWriter();
        const write = writer.write(7);
        const first = await transform.readable.getReader().read();
        await write;
        await writer.close();
        assert.strictEqual(first.value, 7);
    });

    await test("a writer reports state and closes", async () => {
        const stream = new WritableStream({ write() {} });
        const writer = stream.getWriter();
        assert.strictEqual(stream.locked, true);
        assert.strictEqual(writer.desiredSize, 1);
        await writer.write(1);
        await writer.close();
        await writer.closed;
    });

    await test("a failing write rejects the writer", async () => {
        const writer = new WritableStream({
            write() {
                throw new Error("nope");
            },
        }).getWriter();
        await rejects(writer.write(1), (error) => {
            assert.strictEqual(error.message, "nope");
        });
    });

    await test("for await reads a stream and cancels on break", async () => {
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(1);
                controller.enqueue(2);
                controller.close();
            },
        });
        const got = [];
        for await (const value of stream) got.push(value);
        assert.deepStrictEqual(got, [1, 2]);

        let canceled = 0;
        const early = new ReadableStream({
            start(controller) {
                controller.enqueue(1);
                controller.enqueue(2);
            },
            cancel() {
                canceled += 1;
            },
        });
        for await (const value of early) {
            if (value === 1) break;
        }
        await tick();
        assert.strictEqual(canceled, 1);
    });

    await test("ReadableStream.from accepts iterables, async iterables and streams", async () => {
        assert.deepStrictEqual(await readAll(ReadableStream.from(["a", "b"])), ["a", "b"]);
        async function* generate() {
            yield 1;
            yield 2;
        }
        assert.deepStrictEqual(await readAll(ReadableStream.from(generate())), [1, 2]);
        const inner = new ReadableStream({
            start(controller) {
                controller.enqueue(9);
                controller.close();
            },
        });
        assert.deepStrictEqual(await readAll(ReadableStream.from(inner)), [9]);
    });

    await test("queuing strategies report sizes", () => {
        assert.strictEqual(new CountQueuingStrategy({ highWaterMark: 3 }).size(), 1);
        assert.strictEqual(
            new ByteLengthQueuingStrategy({ highWaterMark: 3 }).size(new Uint8Array(5)),
            5,
        );
    });

    await test("the global and the module export the same classes", () => {
        assert.strictEqual(globalThis.ReadableStream, ReadableStream);
        assert.strictEqual(globalThis.WritableStream, WritableStream);
        assert.strictEqual(globalThis.TransformStream, TransformStream);
        assert.strictEqual(globalThis.CountQueuingStrategy, CountQueuingStrategy);
        assert.strictEqual(globalThis.ByteLengthQueuingStrategy, ByteLengthQueuingStrategy);
        assert(new ReadableStream() instanceof globalThis.ReadableStream);
    });

    await test("the global becomes a Node-shaped data property after first read", () => {
        void globalThis.ReadableStream;
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");
        assert.strictEqual(typeof descriptor.value, "function");
        assert.strictEqual(descriptor.writable, true);
        assert.strictEqual(descriptor.enumerable, false);
        assert.strictEqual(descriptor.configurable, true);
    });

    await test("tags match the class names", () => {
        assert.strictEqual(
            Object.prototype.toString.call(ReadableStream.prototype),
            "[object ReadableStream]",
        );
        assert.strictEqual(
            Object.prototype.toString.call(WritableStream.prototype),
            "[object WritableStream]",
        );
        assert.strictEqual(
            Object.prototype.toString.call(TransformStream.prototype),
            "[object TransformStream]",
        );
    });

    if (failures.length > 0) {
        for (const failure of failures) console.log(`not ok ${failure}`);
    }
    console.log(`stream-web: ${passed} passed, ${failed} failed`);
    process.exitCode = failed === 0 ? 0 : 1;
})().catch((error) => {
    console.log(`stream-web: crashed: ${error && error.stack ? error.stack : error}`);
    process.exitCode = 1;
});
