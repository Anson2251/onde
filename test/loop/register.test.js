"use strict";

// `onde:loop` (ADR-0014 WP2a): a poll source drains when its descriptor is readable, and stops
// after `unregister`. The descriptor comes from libc through `onde:ffi`, so this exercises the
// whole path — module resolution, host registration, reactor poll, completion routing, drain.

const assert = require("assert");
const loop = require("onde:loop");
const ffi = require("onde:ffi");

const libc = ffi.dlopen(ffi.libcName, {
    pipe: { args: [ffi.buffer], ret: ffi.i32 },
    write: { args: [ffi.i32, ffi.buffer, ffi.buffer_length], ret: ffi.isize },
    read: { args: [ffi.i32, ffi.buffer, ffi.buffer_length], ret: ffi.isize },
});

const fds = new Int32Array(2);
assert.equal(libc.symbols.pipe(fds), 0, "pipe() failed");
const readFd = fds[0];
const writeFd = fds[1];

// Validation is loud: a bad descriptor or a missing drain is a TypeError, not a silent source.
assert.throws(() => loop.register({ fd: -1, drain() {} }), TypeError);
assert.throws(() => loop.register({ fd: readFd }), TypeError);

let drains = 0;
const source = loop.register({
    fd: readFd,
    drain() {
        drains += 1;
        libc.symbols.read(readFd, new Uint8Array(16), 16);
    },
});
assert.equal(source.refed, true, "a source refs the loop by default");

libc.symbols.write(writeFd, new Uint8Array([1]), 1);

setTimeout(() => {
    assert.equal(drains, 1, "the drain ran when the descriptor became readable");
    assert.equal(source.unregister(), true);
    assert.equal(source.unregister(), false, "unregister is idempotent");

    libc.symbols.write(writeFd, new Uint8Array([1]), 1);
    setTimeout(() => {
        assert.equal(drains, 1, "a stale descriptor does not drain after unregister");
        console.log("loop register: ok");
        process.exit(0);
    }, 50);
}, 50);
