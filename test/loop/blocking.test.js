"use strict";

// `onde:loop` (ADR-0014 WP2b): a blocking source owns the thread's sleep through `wait(ms, waker)`.
//
// The wait polls the waker beside its own work, so a completion can cut it short; the reactor's
// deadline makes it return for a timer. Both paths are asserted here: a 100 ms timer, then an async
// read whose completion arrives while the wait has no deadline at all.

const assert = require("assert");
const ffi = require("onde:ffi");
const fs = require("fs");
const loop = require("onde:loop");

const libc = ffi.dlopen(ffi.libcName, {
    poll: { args: [ffi.buffer, ffi.usize, ffi.i32], ret: ffi.i32 },
});

// struct pollfd { int fd; short events; short revents; } — 8 bytes on the 64-bit targets.
const descriptor = new Uint8Array(8);
const view = new DataView(descriptor.buffer);

const started = Date.now();
let waits = 0;
let drains = 0;
let timerAt = 0;
let readAt = 0;

const source = loop.register({
    wait(ms, wakerFd, signalFd) {
        assert.ok(signalFd >= 0, "the wait gets the waker's signal end");
        waits += 1;
        view.setInt32(0, wakerFd, true);
        view.setInt16(4, 1, true); // POLLIN
        view.setInt16(6, 0, true);
        return libc.symbols.poll(descriptor, 1n, ms) > 0;
    },
    drain() {
        drains += 1;
    },
});
assert.equal(source.refed, true);

setTimeout(() => {
    timerAt = Date.now() - started;
    fs.readFile("/etc/hosts", (error, _data) => {
        assert.ifError(error);
        readAt = Date.now() - started;
        // The drain is its own completion turn, queued after the read; let it run before asserting.
        setTimeout(() => {
            assert.ok(timerAt >= 90, `timer fired at ${timerAt} ms`);
            assert.ok(readAt < 2000, `read completed at ${readAt} ms`);
            assert.ok(drains >= 1, "the waker cut the wait short and the drain ran");
            assert.equal(source.unregister(), true);
            console.log("loop blocking: ok");
            process.exit(0);
        }, 50);
    });
}, 100);
