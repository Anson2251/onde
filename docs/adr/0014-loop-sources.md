# ADR-0014: Loop sources — a reusable wait hook for native event loops

- Status: **proposed (2026-12-01)**, no milestone assigned. WP1, WP2a and WP2b are implemented on
  `feat/loop-sources`; the Cocoa source is implemented in the GUI plugin, not in the runtime. Unblocks the GUI plugin of
  [iup-gui-plugin.md](../research/iup-gui-plugin.md); the prototype that motivated it is
  [examples/gui-counter](../../examples/gui-counter).
- Related: [0003 event loop](0003-event-loop.md), [0010 FFI](0010-ffi-dlopen.md),
  [0012 plugins](0012-plugins.md), [architecture](../internals/architecture.md).

## 1. Context

The loop blocks in exactly one place: `Turn::Wait(timeout)` → `Reactor::wait` (ADR-0003). Every
native library that owns an event loop of its own — IUP/Cocoa, GTK, PipeWire, DBus, a serial port —
delivers its events by waking *that* wait, and today it cannot: a plugin can only call
`IupLoopStep` (poll) or `IupLoopStepWait` (block the isolate thread for good), and neither is a
participation in onde's loop.

The prototype measured what that costs. Polling at 60 Hz costs about 0.5 ms per wake, so an idle
window is 3–4 % of a core; raising the interval to 100 ms cuts that to ~1 % but delays every
JavaScript timer by up to 100 ms, because the interval *is* the deadline. A static window with no
loop at all costs nothing beyond startup. The cost is the wake, not the wait, and the only way to
remove it is to let the process sleep until something actually happens.

ADR-0012 deliberately gives plugins no host ABI, so the hook cannot be "plugin calls into the
runtime". It has to be the other way round: a small, policy-free runtime surface that any library
can join, reachable from JavaScript through `onde:ffi`, and ignorant of what the library is.

## 2. Decision

**Introduce `onde:loop`, a builtin module that lets a library register a *source*: a participant in
the loop's single blocking point.** The runtime learns nothing about GUIs, and the per-platform
work lives in the plugin, not in the runtime.

### 2.1 The protocol

A source implements up to four verbs. All are optional except `drain`.

| Verb | Signature | Meaning |
|---|---|---|
| `fds` | `() => fd[]` | descriptors the reactor should poll (poll path) |
| `timeout` | `() => ms \| null` | earliest deadline this source cares about |
| `wait` | `(ms \| null, waker) => bool` | own the block until deadline or waker; `true` if it owned it |
| `drain` | `(budget) => void` | deliver queued events; runs as a normal turn |

`wait` returns after the deadline, after an event, or after the waker fires. `null` means "no
deadline": block until the waker or an event. That is only safe because of §2.3.

### 2.2 Two shapes, one protocol

- **Poll-based** (GTK/GLib, EFL, PipeWire, DBus, serial): `fds` and `drain` only. The reactor
  includes the descriptors in its own wait; the source costs no JavaScript per wake.
- **Run-loop-based** (Cocoa, Win32 message loop, Haiku): `wait` and `drain`. The source owns the
  thread's sleep, because these loops cannot be polled. **At most one blocking source may be active
  at a time** — the main thread has one run loop — and registering a second is
  `ERR_LOOP_SOURCE_CONFLICT`, not a merge.

A run-loop source may also expose `fds`; the runtime uses `wait` when it is the owner.

### 2.3 The waker

The runtime gives each source a **waker**: a self-pipe / `eventfd` read end on Unix, a `HANDLE` on
Windows. `CompletionSender` signals it whenever a completion, signal or `setImmediate`-wake arrives,
and `onde:loop.wake()` signals it from JavaScript. The source must include it in its wait — on
Cocoa, a `CFFileDescriptor` added to the run loop — so an I/O completion can interrupt a foreign
block.

**Without the waker the design decays into polling**: the only way to notice a completion inside a
foreign block would be a timer, which is exactly L2. The waker is therefore not an optimisation; it
is the mechanism.

### 2.4 Dispatch order

`wait` never calls user code. It queues. `drain` delivers the queue in a **normal turn**, positioned
with completions (phase 2 of ADR-0003's shell), so a source's events are ordered like I/O and never
run nested inside `Reactor::wait`. This keeps the invariant the prototype's inline-dispatch shim
violated: no application callback runs while the loop is blocking.

### 2.5 Adapters

- **Rust**: `ln_sched::Source`, implemented by builtins; `NodeSource` for a future `node:gui` builtin
  that wants no JavaScript hop.
- **JavaScript**: `onde:loop.register({ name, fd, timeout, wait, drain })`, implemented over
  `onde:ffi`. A plugin's source is its shim: `wait` calls the native bounded wait, `drain` pops the
  shim's queue and calls the one dispatcher.

One seam, two adapters. The runtime does not ship a Cocoa source; the IUP plugin does.

### 2.6 Registration and lifecycle

- **Thread**: registration only from the isolate thread. A worker has no reactor, so
  `register` there is `ERR_LOOP_NO_REACTOR`.
- **Scope**: process-wide, like signals, not per-module.
- **Refs**: an active source refs the loop by default, so a window keeps the process alive;
  `source.unref()` turns it into a background source that does not hold the loop.
- **Unregister**: `source.unregister()` removes it on the next turn (never mid-wait), and
  `unregister()` is idempotent. A plugin must unregister **before** it unloads its dylib and before
  `IupClose`; the teardown order is part of the plugin-author contract.
- **Failure**: a `wait` or `drain` that throws is unregistered and reported once; a `wait` that
  returns `true` without waiting, or overruns its deadline by more than a bound, is treated as a
  bug — the reactor clamps the next deadline and reports it. A source that never returns hangs the
  process: plugins are trusted code (ADR-0012 §6), and this is documented rather than mitigated.

## 3. Options considered

- **A. Keep polling** (the prototype's L1, or L2 with an interval). Portable, no runtime change,
  never reaches zero, and the interval trades idle CPU against timer latency. Rejected as the
  design, kept as the fallback when a platform cannot be woken.
- **B. Descriptor registration only** (`loop.addFd`). Zero cost on Linux, covers GTK, audio and
  DBus, and is impossible for Cocoa and Win32 message loops. Rejected as the whole design; it is
  the degenerate case of the protocol and ships with it.
- **C. Full source protocol**, this ADR. Two shapes, one seam, per-platform work in plugins.
- **D. A native ABI for plugins** (a host vtable). Rejected: it is the thing ADR-0012 §14 defers,
  and the JavaScript adapter reaches the same place without it. If a host surface ever arrives, a
  source may be implemented natively too — one more adapter, not a redesign.

## 4. Consequences

**Positive.** Idle cost goes to zero when nothing is pending (`timeout = null`), and timer accuracy
becomes the loop's own deadline rather than a chosen interval. Any library can join the loop with
one protocol. The runtime stays GUI-free, and the per-OS waker — the expensive part — is the
library's owner's problem, not the runtime's.

**Negative.** A new builtin surface that is process-wide and can influence when the loop sleeps;
the single-owner rule has to be enforced and explained; teardown ordering becomes part of the
plugin contract; and a misbehaving source can stall or spin the loop. The first implementation is
Cocoa-only (by the plugin), with Win32 and the poll path later.

**Compatibility.** `onde:loop` is only reachable as `onde:loop`; it is not a Node module. A binary
built without it behaves as today (polling or no native loop). `compat.md` gains a divergence row
when the module lands.

## 5. Testing

- A fake source that records every `wait` deadline; the reactor's deadline must be
  `min(timer deadline, source timeout, null)`.
- The waker: a completion arriving during a 5 s `wait` returns in single-digit milliseconds, and the
  completion is dispatched **before** a timer that was due later.
- Ordering: drained source events run in the completions phase, never inside `wait`.
- Two sources: one blocking and one poll coexist; a second blocking source is refused.
- Lifecycle: `unregister` during a wait is applied on the next turn; a source unregistered before
  its dylib unloads leaves no dangling wait; `unref` lets the process exit with a live source.
- Failure: a throwing `drain` is reported once and unregistered; a source that returns immediately
  is reported and clamped.
- The GUI end to end: the counter at 0 % idle with a window open, and a `< 2 ms` timer error.

## 6. Work breakdown

| WP | Work | Where | Est. |
|---|---|---|---|
| 1 | `Source` trait, reactor integration, waker pipe, deadline math, ref/unref, tests | `ln-sched`, `ln-runtime` | 1 wk |
| 2 | `onde:loop` module, JS adapter, docs, `compat.md` row | `ln-modules`, `js/lib` | 1 wk |
| 3 | Cocoa source: `CFFileDescriptor` waker + `CFRunLoopRunInMode`, behind the IUP shim | plugin (not runtime) | 1–2 wk |
| 4 | Win32 source: `MsgWaitForMultipleObjects` | plugin | later |
| 5 | Poll path: GTK/GLib `prepare/query/check/dispatch` as a reference | plugin | later |

## 7. Open questions

- **Off-thread producers.** An audio capture or a custom network reactor runs its own thread and
  only needs to signal the waker. That is a second verb (`wake`/`push`) rather than a source, and
  the `ln-io` completion path already proves it. Same module, later.
- **Naming.** `onde:loop` versus `onde:sources`; `register` versus `own`. The module owns the
  waker, so `loop` reads better than a bare registry.
- **Waker representation in JavaScript.** `{ kind: "fd" | "handle", value: number }` is portable but
  awkward; a `Ptr`-based object would suit `onde:ffi` less well on Windows.
- **Does a source see the computed deadline, or only its own timeout?** This ADR passes the computed
  deadline to `wait`; `timeout()` is the source's own hint. Both are useful; only `wait` needs the
  final value.
- **Ref semantics for builtins.** A `node:gui` builtin may want to ref only while a window is
  visible, not while a dialog is being constructed.

## 8. What would change this decision

- **The isolate moves off the main thread.** Then Cocoa is no longer on the thread onde runs, the
  single-owner rule changes, and the protocol may become "off-thread producer only".
- **A host ABI arrives.** Sources could be native, the JS adapter becomes one of two, and the
  waker could be a vtable call instead of a file descriptor.
- **A platform cannot be woken** (sandboxed or embedded environments without a usable waker).
  Then that platform keeps L2 polling with a documented interval, and the module is not the answer
  there.
- **Measurement disagrees.** If the poll path turns out to cover the GUI on the platforms that
  matter (GTK on Linux), the run-loop shape can be dropped to a plugin-local workaround.
