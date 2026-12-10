"use strict";

// AsyncLocalStorage cleanup checks. Differential against Node: prints only deterministic
// booleans so node and onde must agree byte-for-byte.

const { AsyncLocalStorage } = require("async_hooks");

const als = new AsyncLocalStorage();

// 1. Many als.run() invocations with promises stay bounded and never leak stores outside run().
const before = process.memoryUsage().heapUsed;
const RUNS = 50_000;
let sawStore = true;
for (let i = 0; i < RUNS; i += 1) {
    als.run(i, () => {
        if (als.getStore() !== i) sawStore = false;
        Promise.resolve(i);
    });
}
console.log("runs ok", sawStore && als.getStore() === undefined);

// 2. A throwing callback inside als.run() restores the outer store cleanly.
let runThrew = false;
als.run("outer", () => {
    try {
        als.run("inner", () => {
            throw new Error("boom");
        });
    } catch (err) {
        runThrew = err.message === "boom";
    }
    console.log("run throw restores outer", runThrew && als.getStore() === "outer");
});
console.log("outside after throw", als.getStore() === undefined);

setTimeout(() => {
    for (let i = 0; i < 32; i += 1) {
        globalThis.__gc_nudge = new Array(100000).fill(i);
    }
    globalThis.__gc_nudge = undefined;
}, 40);

setTimeout(() => {
    const growth = process.memoryUsage().heapUsed - before;
    console.log("bounded", growth < 128 * 1024 * 1024);
    als.disable();
    console.log("done");
}, 100);
