"use strict";

// Web Streams probe: one deterministic line per check, so two runs can be diffed.
//
//   node test/js/spikes/web-streams-polyfill.js native
//   node test/js/spikes/web-streams-polyfill.js /path/to/web-streams-polyfill/dist/ponyfill.js
//   onde test/js/spikes/web-streams-polyfill.js /path/to/web-streams-polyfill/dist/ponyfill.js
//
// `native` loads `node:stream/web` (the oracle); a path loads that ponyfill build. The run under
// Node with the ponyfill is the control that separates engine differences from implementation
// differences. Every check races a 250 ms timer: a stream that never settles prints `pending`
// instead of hanging the probe.
//
// This is a spike artifact, not part of `test/js/run.sh`: the differential suite that M11 keeps is
// `test/js/lib/stream-web.test.js`. See docs/research/web-streams-polyfill-2026-12-01.md.

const target = process.argv[2];
if (!target) {
    console.error("usage: web-streams-polyfill.js native|<ponyfill.js>");
    process.exit(2);
}
const ws = target === "native" ? require("stream/web") : require(require("path").resolve(target));
const out = [];

function log(name, value) {
    out.push(name + " = " + value);
}
function show(value) {
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "object")
        return Object.prototype.toString.call(value) + ":" + JSON.stringify(value);
    return String(value);
}
function raced(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ pending: true }), ms);
        Promise.resolve(promise).then(
            (value) => {
                clearTimeout(timer);
                resolve({ value });
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}
async function attempt(name, fn) {
    try {
        const result = await raced((async () => fn())(), 250);
        log(name, result.pending ? "pending" : "ok " + show(result.value));
    } catch (error) {
        log(
            name,
            "throw " +
                (error && error.constructor && error.constructor.name) +
                ": " +
                (error && error.message),
        );
    }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

(async () => {
    log("exports", Object.keys(ws).sort().join(","));

    // Constructors and argument validation.
    await attempt("ctor-no-args", () => {
        new ws.ReadableStream();
        return "constructed";
    });
    await attempt("ctor-null", () => {
        new ws.ReadableStream(null);
        return "constructed";
    });
    await attempt("hwm-negative", () => new ws.ReadableStream({}, { highWaterMark: -1 }));
    await attempt("strategy-size-not-fn", () => new ws.ReadableStream({}, { size: 1 }));
    await attempt(
        "byte-size-fn",
        () => new ws.ReadableStream({ type: "bytes" }, { size: () => 1 }),
    );
    await attempt("bad-type", () => new ws.ReadableStream({ type: "blob" }));
    await attempt("reader-brand", () => ws.ReadableStream.prototype.getReader.call({}));

    // Locking and cancellation.
    await attempt("double-reader", () => {
        const stream = new ws.ReadableStream({
            start(c) {
                c.close();
            },
        });
        stream.getReader();
        return stream.getReader();
    });
    await attempt("cancel-after-reader", () => {
        const stream = new ws.ReadableStream({
            start(c) {
                c.close();
            },
        });
        stream.getReader();
        return stream.cancel("why");
    });
    await attempt("release-lock-then-read", async () => {
        const stream = new ws.ReadableStream({
            start(c) {
                c.close();
            },
        });
        const reader = stream.getReader();
        reader.releaseLock();
        return reader.read();
    });

    // Close and error settle pending reads.
    await attempt("close-pending-read", async () => {
        let controller;
        const stream = new ws.ReadableStream({
            start(c) {
                controller = c;
            },
        });
        const read = stream.getReader().read();
        controller.close();
        return read;
    });
    await attempt("error-pending-read", async () => {
        let controller;
        const stream = new ws.ReadableStream({
            start(c) {
                controller = c;
            },
        });
        const read = stream.getReader().read();
        controller.error(new RangeError("boom"));
        await read;
    });
    await attempt("enqueue-after-close", () => {
        let controller;
        new ws.ReadableStream({
            start(c) {
                controller = c;
                c.close();
            },
        });
        controller.enqueue("x");
    });

    // Backpressure and desiredSize.
    await attempt("backpressure", async () => {
        let pulls = 0,
            controller;
        const stream = new ws.ReadableStream(
            {
                start(c) {
                    controller = c;
                },
                pull(c) {
                    pulls += 1;
                    if (pulls <= 3) c.enqueue(pulls);
                },
            },
            new ws.CountQueuingStrategy({ highWaterMark: 2 }),
        );
        await tick();
        const before = pulls;
        const reader = stream.getReader();
        const got = [];
        for (let i = 0; i < 3; i += 1) got.push((await reader.read()).value);
        await tick();
        return { before, after: pulls, got, size: controller.desiredSize };
    });

    // Byte streams and BYOB.
    await attempt("bytes-default-reader", async () => {
        const stream = new ws.ReadableStream({
            type: "bytes",
            start(c) {
                c.enqueue(new Uint8Array([1, 2, 3]));
                c.close();
            },
        });
        const reader = stream.getReader();
        const first = await reader.read();
        const second = await reader.read();
        return {
            first: [first.value.constructor.name, Array.from(first.value)],
            done: second.done,
        };
    });
    await attempt("byob-read", async () => {
        const stream = new ws.ReadableStream({
            type: "bytes",
            start(c) {
                c.enqueue(new Uint8Array([1, 2, 3, 4]));
                c.close();
            },
        });
        const reader = stream.getReader({ mode: "byob" });
        const view = new Uint8Array(4);
        const first = await reader.read(view);
        const second = await reader.read(new Uint8Array(4));
        return {
            first: Array.from(first.value),
            detached: view.byteLength,
            done: second.done,
            tail: second.value.byteLength,
        };
    });
    await attempt("byob-min", async () => {
        const stream = new ws.ReadableStream({
            type: "bytes",
            start(c) {
                c.enqueue(new Uint8Array([1, 2, 3, 4]));
                c.close();
            },
        });
        return Array.from(
            (await stream.getReader({ mode: "byob" }).read(new Uint8Array(4), { min: 3 })).value,
        );
    });
    await attempt("auto-allocate", async () => {
        const stream = new ws.ReadableStream({
            type: "bytes",
            autoAllocateChunkSize: 4,
            pull(c) {
                c.byobRequest.respond(2);
                c.close();
            },
        });
        const chunk = (await stream.getReader().read()).value;
        return { length: chunk.byteLength, kind: chunk.constructor.name };
    });

    // Tee.
    await attempt("tee", async () => {
        const stream = new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
                c.enqueue(2);
                c.close();
            },
        });
        const [left, right] = stream.tee();
        const readAll = async (s) => {
            const reader = s.getReader();
            const got = [];
            for (;;) {
                const x = await reader.read();
                if (x.done) return got;
                got.push(x.value);
            }
        };
        return { left: await readAll(left), right: await readAll(right) };
    });
    await attempt("tee-cancel-both", async () => {
        let canceled = 0,
            reason = null;
        const stream = new ws.ReadableStream({
            cancel(r) {
                canceled += 1;
                reason = r;
            },
        });
        const [left, right] = stream.tee();
        const leftCancel = left.cancel("a");
        await right.getReader().cancel("b");
        await leftCancel;
        return { canceled, reason };
    });
    await attempt("tee-bytes", async () => {
        const stream = new ws.ReadableStream({
            type: "bytes",
            start(c) {
                c.enqueue(new Uint8Array([7, 8]));
                c.close();
            },
        });
        const [left, right] = stream.tee();
        const a = (await left.getReader().read()).value;
        const b = (await right.getReader().read()).value;
        return { shared: a.buffer === b.buffer, a: Array.from(a), b: Array.from(b) };
    });

    // Piping.
    await attempt("pipe-to", async () => {
        const stream = new ws.ReadableStream({
            start(c) {
                c.enqueue("a");
                c.enqueue("b");
                c.close();
            },
        });
        const seen = [];
        await stream.pipeTo(
            new ws.WritableStream({
                write(chunk) {
                    seen.push(chunk);
                },
            }),
        );
        return seen;
    });
    await attempt("pipe-to-prevent-close", async () => {
        let closed = false;
        const destination = new ws.WritableStream({
            write() {},
            close() {
                closed = true;
            },
        });
        await new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
                c.close();
            },
        }).pipeTo(destination, { preventClose: true });
        await tick();
        return { closed, locked: destination.locked };
    });
    await attempt("pipe-to-destination-error", async () => {
        let canceled = false;
        const source = new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
            },
            cancel() {
                canceled = true;
            },
        });
        let message = "no error";
        try {
            await source.pipeTo(
                new ws.WritableStream({
                    write() {
                        throw new Error("sink");
                    },
                }),
            );
        } catch (error) {
            message = error.message;
        }
        return { message, canceled };
    });
    await attempt("pipe-to-abort", async () => {
        const controller = new AbortController();
        const source = new ws.ReadableStream({});
        const piped = source.pipeTo(new ws.WritableStream({}), { signal: controller.signal });
        setTimeout(() => controller.abort(), 5);
        await piped;
    });
    await attempt("pipe-to-bad-signal", () =>
        new ws.ReadableStream().pipeTo(new ws.WritableStream(), { signal: {} }),
    );

    // TransformStream.
    await attempt("pipe-through", async () => {
        const transform = new ws.TransformStream({
            transform(chunk, c) {
                c.enqueue(chunk + "!");
            },
            flush(c) {
                c.enqueue("flush");
            },
        });
        const reader = ws.ReadableStream.from(["a", "b"]).pipeThrough(transform).getReader();
        const got = [];
        for (;;) {
            const x = await reader.read();
            if (x.done) return got;
            got.push(x.value);
        }
    });
    await attempt("transform-backpressure", async () => {
        const transform = new ws.TransformStream({
            transform(chunk, c) {
                c.enqueue(chunk);
            },
        });
        const writer = transform.writable.getWriter();
        const write = writer.write(1);
        const first = await transform.readable.getReader().read();
        await write;
        await writer.close();
        return first.value;
    });

    // WritableStream.
    await attempt("writer", async () => {
        const states = [];
        const stream = new ws.WritableStream({
            write() {
                states.push("write");
            },
            close() {
                states.push("close");
            },
        });
        const writer = stream.getWriter();
        states.push("locked=" + stream.locked, "desired=" + writer.desiredSize);
        await writer.write(1);
        states.push("desired=" + writer.desiredSize);
        await writer.close();
        await writer.closed;
        return states;
    });
    await attempt("writer-error", async () => {
        const writer = new ws.WritableStream({
            write() {
                throw new Error("nope");
            },
        }).getWriter();
        await writer.write(1);
    });
    await attempt("write-after-close", async () => {
        const writer = new ws.WritableStream({}).getWriter();
        await writer.close();
        await writer.write(1);
    });
    await attempt("abort", async () => {
        let reason;
        const stream = new ws.WritableStream({
            abort(r) {
                reason = r;
            },
        });
        await stream.abort("why");
        return { reason, tag: Object.prototype.toString.call(stream) };
    });

    // Async iteration and ReadableStream.from.
    await attempt("values", async () => {
        const got = [];
        for await (const value of new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
                c.enqueue(2);
                c.close();
            },
        }))
            got.push(value);
        return got;
    });
    await attempt("values-break-cancels", async () => {
        let canceled = 0;
        const stream = new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
                c.enqueue(2);
            },
            cancel() {
                canceled += 1;
            },
        });
        for await (const value of stream) {
            if (value === 1) break;
        }
        await tick();
        return { canceled };
    });
    await attempt("values-prevent-cancel", async () => {
        let canceled = 0;
        const stream = new ws.ReadableStream({
            start(c) {
                c.enqueue(1);
            },
            cancel() {
                canceled += 1;
            },
        });
        const iterator = stream.values({ preventCancel: true });
        await iterator.next();
        await iterator.return("done");
        await tick();
        return { canceled };
    });
    await attempt("from-iterable", async () => {
        const got = [];
        for await (const value of ws.ReadableStream.from(["a", "b"])) got.push(value);
        return got;
    });
    await attempt("from-async-iterable", async () => {
        async function* generate() {
            yield 1;
            yield 2;
        }
        const got = [];
        for await (const value of ws.ReadableStream.from(generate())) got.push(value);
        return got;
    });
    await attempt("from-a-stream", async () => {
        const got = [];
        for await (const value of ws.ReadableStream.from(
            new ws.ReadableStream({
                start(c) {
                    c.enqueue(9);
                    c.close();
                },
            }),
        ))
            got.push(value);
        return got;
    });
    await attempt("from-not-iterable", () => ws.ReadableStream.from(42));

    // Object shapes.
    {
        const readable = new ws.ReadableStream();
        log(
            "tags",
            [
                Object.prototype.toString.call(readable),
                Object.prototype.toString.call(new ws.WritableStream()),
                Object.prototype.toString.call(new ws.TransformStream()),
                typeof readable[Symbol.asyncIterator],
            ].join(","),
        );
        log("prototype", Object.getOwnPropertyNames(ws.ReadableStream.prototype).sort().join(","));
        log("count-size", new ws.CountQueuingStrategy({ highWaterMark: 3 }).size() === 1);
        log(
            "byte-length-size",
            new ws.ByteLengthQueuingStrategy({ highWaterMark: 3 }).size(new Uint8Array(5)) === 5,
        );
    }

    console.log(out.join("\n"));
})().catch((error) => {
    console.error("FATAL", error);
    process.exit(1);
});
