"use strict";

// `Callback` (§9): same-thread invocation, pointer arguments, exception parking and the v1
// threadsafe refusal.

const { test, run, assert, equal, throwsCode } = require("./harness.js");
const ffi = require("onde:ffi");

const path = process.env.ONDE_FFI_FIXTURE;
if (!path) throw new Error("ONDE_FFI_FIXTURE is not set; run this through test/ffi/run.sh");

const lib = ffi.dlopen(path, {
    fixture_call_cb: {
        args: [ffi.Callback.of([ffi.i32, ffi.i32], ffi.i32), ffi.i32, ffi.i32],
        ret: ffi.i32,
    },
    fixture_call_cb_n: { args: [ffi.Callback.of([ffi.i32], ffi.i32), ffi.i32], ret: ffi.i32 },
    fixture_call_void_cb: {
        args: [ffi.Callback.of([], ffi.voidType), ffi.i32],
        ret: ffi.i32,
    },
    fixture_call_cb_ptrs: {
        args: [
            ffi.Callback.of([ffi.Ptr.of(ffi.i32), ffi.Ptr.of(ffi.i32)], ffi.i32),
            ffi.i32,
            ffi.i32,
        ],
        ret: ffi.i32,
    },
    fixture_call_cb_thread: { args: [ffi.Callback.of([ffi.i32], ffi.i32), ffi.i32], ret: ffi.i32 },
    fixture_add_i32: { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
    fixture_is_null: { args: [ffi.Ptr], ret: ffi.i32 },
});

test("a comparator runs inline", () => {
    const compare = new ffi.Callback((a, b) => a - b, {
        args: [ffi.i32, ffi.i32],
        ret: ffi.i32,
    });
    try {
        equal(lib.symbols.fixture_call_cb(compare, 20, 22), -2);
        assert(compare.ptr instanceof ffi.Ptr, "Callback.ptr must be a Ptr");
    } finally {
        compare.close();
    }
});

test("the callback is invoked exactly N times", () => {
    let calls = 0;
    const accumulate = new ffi.Callback(
        (i) => {
            calls += 1;
            return i * 2;
        },
        { args: [ffi.i32], ret: ffi.i32 },
    );
    try {
        equal(lib.symbols.fixture_call_cb_n(accumulate, 5), 20);
        equal(calls, 5);
        equal(lib.symbols.fixture_call_cb_n(accumulate, 0), 0);
        equal(calls, 5);
    } finally {
        accumulate.close();
    }
});

test("a void callback return is accepted", () => {
    let calls = 0;
    const notify = new ffi.Callback(
        () => {
            calls += 1;
        },
        { args: [], ret: ffi.voidType },
    );
    try {
        // Regression: a void callback's `null` return used to be rejected by
        // Rust js_to_value ("null is only valid for a pointer or cstring"),
        // which made every native IUP callback throw after gui_drain returned.
        equal(lib.symbols.fixture_call_void_cb(notify, 3), 3);
        equal(calls, 3);
    } finally {
        notify.close();
    }
});

test("pointer arguments are readable in the callback", () => {
    const multiply = new ffi.Callback((a, b) => ffi.read.i32(a, 0) * ffi.read.i32(b, 0), {
        args: [ffi.Ptr.of(ffi.i32), ffi.Ptr.of(ffi.i32)],
        ret: ffi.i32,
    });
    try {
        equal(lib.symbols.fixture_call_cb_ptrs(multiply, 6, 7), 42);
    } finally {
        multiply.close();
    }
});

test("a callback can re-enter FFI", () => {
    const reentrant = new ffi.Callback((a) => lib.symbols.fixture_add_i32(a, 1), {
        args: [ffi.i32],
        ret: ffi.i32,
    });
    try {
        equal(lib.symbols.fixture_call_cb_n(reentrant, 4), 10);
    } finally {
        reentrant.close();
    }
});

test("a thrown callback exception surfaces after the outer call", () => {
    const bad = new ffi.Callback(
        () => {
            throw new Error("boom from callback");
        },
        { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
    );
    try {
        let caught = null;
        try {
            lib.symbols.fixture_call_cb(bad, 1, 2);
        } catch (error) {
            caught = error;
        }
        assert(caught !== null, "the callback exception did not surface");
        equal(caught.message, "boom from callback");
        // The engine is still healthy after the parked exception.
        equal(lib.symbols.fixture_add_i32(2, 3), 5);
    } finally {
        bad.close();
    }
});

test("the callback return type is coerced", () => {
    const truthy = new ffi.Callback(() => true, { args: [ffi.i32], ret: ffi.bool });
    try {
        // fixture_call_cb_n sums an int; a bool return is read as 1.
        equal(lib.symbols.fixture_call_cb_n(truthy, 3), 3);
    } finally {
        truthy.close();
    }
});

test("closing the library from inside a call is refused", () => {
    const owner = ffi.dlopen(path, {
        fixture_call_cb_n: { args: [ffi.Callback.of([ffi.i32], ffi.i32), ffi.i32], ret: ffi.i32 },
    });
    let closeCode = null;
    const inside = new ffi.Callback(
        (i) => {
            try {
                owner.close();
            } catch (error) {
                closeCode = error.code;
            }
            return i;
        },
        { args: [ffi.i32], ret: ffi.i32 },
    );
    try {
        owner.symbols.fixture_call_cb_n(inside, 1);
        equal(closeCode, "ERR_FFI_LIVE_REFERENCES");
        // The image is still loaded, so the handle works after the call.
        equal(owner.symbols.fixture_call_cb_n(inside, 2), 1);
    } finally {
        inside.close();
        owner.close();
    }
});

test("closing a callback from inside itself is refused", () => {
    const holder = { callback: null };
    let closeCode = null;
    holder.callback = new ffi.Callback(
        (i) => {
            try {
                holder.callback.close();
            } catch (error) {
                closeCode = error.code;
            }
            return i;
        },
        { args: [ffi.i32], ret: ffi.i32 },
    );
    try {
        equal(lib.symbols.fixture_call_cb_n(holder.callback, 2), 1);
        equal(closeCode, "ERR_FFI_LIVE_REFERENCES");
        // The failed close did not mark the callback closed, so it is still usable until finally.
        assert(holder.callback.ptr !== null, "callback must remain open after failed close()");
    } finally {
        holder.callback.close();
    }
    equal(holder.callback.address, 0n);
    equal(holder.callback.ptr, null);
    throwsCode(() => lib.symbols.fixture_call_cb_n(holder.callback, 1), "ERR_FFI_CLOSED");
});

test("a callback invoked from a foreign thread does not enter the engine", () => {
    let entered = false;
    const foreign = new ffi.Callback(
        (value) => {
            entered = true;
            return value + 1;
        },
        { args: [ffi.i32], ret: ffi.i32 },
    );
    try {
        // The trampoline refuses to enter QuickJS off the isolate thread and zeroes the return.
        equal(lib.symbols.fixture_call_cb_thread(foreign, 41), 0);
        equal(entered, false);
        // The isolate is still healthy.
        equal(lib.symbols.fixture_add_i32(2, 3), 5);
    } finally {
        foreign.close();
    }
});

test("a closed callback cannot be passed as an argument", () => {
    const closed = new ffi.Callback(() => 1, { args: [ffi.i32, ffi.i32], ret: ffi.i32 });
    closed.close();
    equal(closed.address, 0n);
    equal(closed.ptr, null);
    throwsCode(() => lib.symbols.fixture_call_cb(closed, 1, 2), "ERR_FFI_CLOSED");
    // Direct `Ptr` argument path must also reject a closed callback instead of passing stale address.
    throwsCode(() => lib.symbols.fixture_is_null(closed), "ERR_FFI_CLOSED");
});

test("a callback return conversion failure parks its exception cleanly", () => {
    // Returning an out-of-range BigInt via raw host callback wrapper exercises Rust js_to_value Err.
    const raw = globalThis.__ln_host.ffi;
    const bad = new ffi.Callback(() => "not-an-int", { args: [ffi.i32, ffi.i32], ret: ffi.i32 });
    try {
        throwsCode(() => lib.symbols.fixture_call_cb(bad, 1, 2), "ERR_INVALID_ARG_VALUE");
        // Engine stays healthy after return-conversion error.
        equal(lib.symbols.fixture_add_i32(2, 3), 5);
    } finally {
        bad.close();
    }
    // Also exercise Rust-side `js_to_value` failing inside `host.ffi.callback` directly.
    const i32Id = raw.typeRegister({ k: "int", bits: 32, signed: true });
    const rawCb = raw.callback([i32Id, i32Id], i32Id, false, () => "bad-host-return");
    try {
        let caught = null;
        try {
            lib.symbols.fixture_call_cb(rawCb.address, 1, 2);
        } catch (error) {
            caught = error;
        }
        assert(caught !== null, "host return conversion error must surface");
        equal(caught.code, "ERR_INVALID_ARG_TYPE");
        equal(lib.symbols.fixture_add_i32(10, 20), 30);
    } finally {
        raw.callbackClose(rawCb.id);
    }
});

test("threadsafe callbacks are refused in v1", () => {
    throwsCode(
        () => new ffi.Callback(() => {}, { args: [], ret: ffi.voidType, threadsafe: true }),
        "ERR_FFI_UNSUPPORTED_THREADSAFE",
    );
});

test("a callback can be disposed with using", () => {
    let ref;
    {
        using disposed = new ffi.Callback(() => 1, { args: [ffi.i32, ffi.i32], ret: ffi.i32 });
        ref = disposed;
        equal(lib.symbols.fixture_call_cb(disposed, 1, 2), 1);
    }
    throwsCode(() => lib.symbols.fixture_call_cb(ref, 1, 2), "ERR_FFI_CLOSED");
    ref.close(); // idempotent
});

test("a dlopen library handle can be disposed with using", () => {
    let handle;
    {
        using scoped = ffi.dlopen(lib.path, {
            fixture_add_i32: { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
        });
        handle = scoped;
        equal(scoped.closed, false);
        equal(scoped.symbols.fixture_add_i32(4, 5), 9);
    }
    equal(handle.closed, true);
    handle.close(); // idempotent
});

run();
