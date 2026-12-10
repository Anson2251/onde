# `onde:loop`

Event-loop source hooks for integrating native file descriptors or foreign run loops (such as a GUI
toolkit or native event queue) into onde's single-thread reactor.

- **Specifier:** `require("onde:loop")` / `import { register, wake } from "onde:loop"`
- **Cargo feature:** Always included
- **Permission gate:** None
- **Design record:** [ADR-0014](../../adr/0014-loop-sources.md)

## Overview

`onde` owns a single blocking reactor wait per event-loop turn. Rather than forcing native
integrations to spin a `setInterval` timer, `onde:loop` lets a native library plug into that wait
in one of two shapes:

1. **Poll source (`{ fd, drain }`):** Supplies a readable OS file descriptor. onde's reactor polls
   `fd` alongside its own completion channel; when `fd` becomes readable, onde invokes `drain` as a
   normal completion macrotask. Multiple poll sources may be registered concurrently.
2. **Blocking source (`{ wait, drain }`):** A foreign run loop (for example Cocoa/AppKit, GTK, or a
   custom `poll`/`epoll` loop) owns the thread's sleep via `wait(ms, wakerFd, signalFd)`. onde
   passes the deadline of its next timer (`-1` if none) and a self-pipe waker so async I/O
   completions and timers cut the foreign wait short. At most **one** blocking source may be active
   at a time.

Both shapes run `drain(budget)` as a normal scheduler macrotask, followed by the standard microtask
checkpoint (`process.nextTick` and Promises).

> **Main isolate only:** `onde:loop` sources belong to the main isolate. Calling `register()` from a
> `worker_threads` worker throws `ERR_LOOP_NO_REACTOR`.

## API

### `register(options)`

Registers a loop source and returns a handle object.

**Options:**

| Property | Type | Required | Description |
|---|---|---|---|
| `fd` | `number` | Poll mode only | Non-negative integer file descriptor polled for readability (`POLLIN` on Unix) |
| `wait` | `function` | Blocking mode only | `(ms, wakerFd, signalFd) => boolean` owning the reactor's blocking wait |
| `drain` | `function` | Yes | `(budget) => void` invoked as a completion macrotask to dispatch pending native events (default `budget = 32`); must not block |
| `ref` | `boolean` | No (default `true`) | Whether this source holds an active loop reference keeping the process alive |

**Blocking `wait(ms, wakerFd, signalFd)` contract:**
- `ms`: Milliseconds until the next timer deadline, or `-1` when there is no timer deadline.
- `wakerFd`: Read end of the runtime's internal waker pipe. The foreign loop **must** watch
  `wakerFd` for readability so completed async ops (fs, timers, sockets, `wake()`) interrupt the
  wait promptly.
- `signalFd`: Write end of the same waker pipe. A native callback that queues work mid-wait can
  write one byte to `signalFd` to wake the loop.
- Return value: `true` if the source has events ready for `drain()`, `false` otherwise. If `wait`
  throws, the error is surfaced on the next `drain` turn through normal uncaught-exception routing.

**Returned handle:**

| Member | Type | Description |
|---|---|---|
| `id` | `number` | Unique internal source ID |
| `unregister()` | `() => boolean` | Removes the source and releases its ref if active. Idempotent (`true` on first removal, `false` thereafter). Safe to call from inside `drain()`. |
| `ref()` | `() => boolean` | Marks the source as keeping the event loop alive. Safe from inside `drain()`. |
| `unref()` | `() => boolean` | Drops the source's keepalive ref so the process can exit when no other work remains. Safe from inside `drain()`. |
| `refed` | `boolean` (getter) | Current ref state of this handle |

Re-entrant `register()`, `unregister()`, `ref()`, and `unref()` calls made while `drain()` is
executing are queued and applied immediately when `drain()` returns.

### `wake()`

Wakes the reactor without attaching a completion. Useful when a source queues work of its own and
needs the loop to take another turn.

## Examples

### Poll source (watching a native pipe descriptor)

```js
const loop = require("onde:loop");
const ffi = require("onde:ffi");

const libc = ffi.dlopen(ffi.libcName, {
    pipe: { args: [ffi.buffer], ret: ffi.i32 },
    read: { args: [ffi.i32, ffi.buffer, ffi.buffer_length], ret: ffi.isize },
    write: { args: [ffi.i32, ffi.buffer, ffi.buffer_length], ret: ffi.isize },
});

const fds = new Int32Array(2);
libc.symbols.pipe(fds);
const [readFd, writeFd] = fds;

const scratch = new Uint8Array(64);
const source = loop.register({
    fd: readFd,
    drain() {
        const n = Number(libc.symbols.read(readFd, scratch, scratch.length));
        console.log("drained bytes:", n);
        source.unregister();
    },
});

libc.symbols.write(writeFd, new Uint8Array([1, 2, 3]), 3);
```

### Blocking source (foreign wait watching `wakerFd`)

```js
const loop = require("onde:loop");
const ffi = require("onde:ffi");

const libc = ffi.dlopen(ffi.libcName, {
    poll: { args: [ffi.buffer, ffi.usize, ffi.i32], ret: ffi.i32 },
});

// struct pollfd { int fd; short events; short revents; } (8 bytes on 64-bit Unix)
const pollfd = new Uint8Array(8);
const view = new DataView(pollfd.buffer);

const source = loop.register({
    wait(ms, wakerFd, _signalFd) {
        view.setInt32(0, wakerFd, true);
        view.setInt16(4, 1, true); // POLLIN
        view.setInt16(6, 0, true);
        return libc.symbols.poll(pollfd, 1n, ms) > 0;
    },
    drain(budget) {
        // Dispatch up to `budget` queued native events without blocking.
    },
});

setTimeout(() => {
    source.unregister();
}, 100);
```

## Error codes

| Code | Meaning |
|---|---|
| `ERR_INVALID_ARG_TYPE` | `options` is not an object, `drain` is missing/not a function, or `wait` is neither `undefined` nor a function |
| `ERR_INVALID_ARG_VALUE` | Poll source `fd` is not a non-negative integer |
| `ERR_LOOP_INVALID_FD` | Host received a negative descriptor for a poll source |
| `ERR_LOOP_NO_REACTOR` | `register()` was called inside a worker thread instead of the main isolate |
| `ERR_LOOP_SOURCE_CONFLICT` | A blocking source is already registered (only one blocking source may own the thread's wait) |
| `ERR_LOOP_SOURCE_EXISTS` | Duplicate source ID registration |
