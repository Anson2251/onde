# A GUI plugin for onde: is IUP the right base?

> Status: proposal, 2026-12-01. Analysis plus a working spike. Direction chosen in review:
> **plugin pattern (ADR-0012), native widgets, macOS first.** No code committed yet; §10 is the
> prerequisite list for that direction.
> Related: [ADR-0012 plugins](../adr/0012-plugins.md), [ADR-0010 FFI](../adr/0010-ffi-dlopen.md),
> [ffi-plan.md](../plans/ffi-plan.md), [architecture.md](../internals/architecture.md).

The proposal on the table is "fork IUP and develop a GUI plugin on this model". That sentence
contains three decisions that can be made separately, and only the third one is about forking:

1. **Toolkit.** Native widgets from a C library (IUP), versus a Rust toolkit (Slint, egui), versus a
   system webview.
2. **Where the integration lives.** A plugin (ADR-0012: `cdylib` plus a glue over `onde:ffi`) or a
   builtin module (a Cargo feature, like `node:sqlite`).
3. **Fork or bind.** Whether to own a copy of the toolkit at all.

This page answers 2 and 3 with measurements from a spike on this machine, and records what 1 costs.

## 1. What IUP is now

| Fact | Value | Source |
|---|---|---|
| License | MIT, compatible with onde's MPL-2.0 | [SourceForge](https://sourceforge.net/projects/iup/) |
| Upstream version | 3.32, 2025-01-06 (bug fixes, Ubuntu 24) | [IUP news](https://sourceforge.net/p/iup/news/) |
| Upstream state | **maintenance-only since 3.31** (2023-10-16): "IUP is on hold… its maintenance is restricted to bug fixes" | same |
| Repository | SVN on SourceForge; no official git | — |
| Build | Tecmake upstream; CMake contribution since 3.28 | 3.28 news |
| Upstream drivers | Win32, GTK2/3, Motif; Cocoa/Android/CocoaTouch/Emscripten contributed in 3.28 | 3.28 news |
| API | C, string-named attributes, callbacks; LED layout language; Lua binding | IUP docs |
| JavaScript binding | none found on GitHub or npm (2026-12-01) | search |

Two consequences. The freeze is *good* for a fork: there is no churn to merge. It is *bad* for a
project that needs a bug fixed in the toolkit, and it means the interesting work has already left
upstream — see §2.

## 2. The fork that already exists

[gen2brain/iup-go](https://github.com/gen2brain/iup-go) is not a binding around a stock library: it
carries the C library itself, with **Cocoa, WinUI, Qt5/6, Qt Quick, GTK4, FLTK, EFL, Motif, GNUstep,
Haiku, Android, iOS and Emscripten** drivers, a CMake build (`iup/external`), prebuilt libraries for
`darwin`/`windows` on amd64 and arm64, and a packaging tool. MIT, last push 2026-11-28, and its
`VERSION` file says **4.1.0** — the tree has diverged from 3.32 in API as well as in drivers.

The macOS work is the part that matters here. Upstream's Cocoa driver arrived as a contribution in
3.28 and was never finished; this fork's author reports 60+ examples working, no `.app` bundle
required, menu bar generated at runtime, tested from macOS 10.15 to 26 ([iup-users thread,
2025-11-21](https://sourceforge.net/p/iup/mailman/message/59262508/)). The same thread reports a
new GTK4 driver and a Qt driver, and an EGL path that supports Wayland.

So "fork upstream 3.32 to get a working macOS driver" duplicates a maintained tree, and would bind
onde to an API generation (3.32) that the active fork has already left (4.1.0). If a fork is
wanted, this is the tree to fork or vendor — and its CMake build makes that cheap.

## 3. The spike: IUP Cocoa, driven from onde

Built on this machine (macOS arm64) with Apple clang:

```sh
cmake -B build -DIUP_BACKEND=cocoa -DBUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release
cmake --build build -j8
```

| Measurement | Result |
|---|---|
| Configure | 2.3 s |
| Build (8 jobs) | 19.5 s |
| `libiup.4.1.0.dylib` | **2.36 MB**, core + Cocoa driver only (no GL, web, plot, ctrl) |
| Runtime version | `IUP 4.1.0`, `DRIVER Cocoa` |

A ~40-line script then opened a dialog through `onde:ffi`: `IupOpen` → `IupDialog(IupLabel(...))` →
`IupShow` → `IupLoopStep` pump, with a 100 ms `IupTimer` whose `ACTION_CB` is a JavaScript closure.
The window appears with the right title and label, follows the system dark mode, works without an
`.app` bundle, and closes cleanly. The JS callback fires from inside `IupLoopStep`, on the isolate
thread, exactly as `ffi-plan.md` §9 describes for same-thread callbacks. Nothing in the runtime had
to change for this much.

### 3.1 Three constraints the spike exposed

**(a) `IupSetAttribute` does not copy the value.** IUP's copying form is `IupSetStrAttribute`, "same
as `IupStoreAttribute`" (IUP docs, `iup_setattribute.md` §62); `IupSetAttribute` keeps the caller's
pointer. From C that is fine because string literals live forever. From JavaScript the buffer is
only valid for the call (`ffi-plan.md` §4), so every string attribute set through `onde:ffi`
dangles. The first spike run produced a dialog whose title read back as the attribute *name*, and a
timer that fired every ~1.4 ms because `iupAttribGetInt("TIME")` parsed freed bytes. Switching every
set to `IupStoreAttribute` fixed both. A binding that mirrors the C names will reproduce this bug;
the binding must expose only the storing form.

**(b) `IupLoopStep` never blocks.** A naive pump ran **67,720 steps in 2.5 s** (~27k/s, one core
saturated). The pump has to be rate-limited: an 8 ms `setInterval` pump gave 219 pumps in 2 s and
about 0.3 s of CPU, with the UI responsive throughout.

**(c) IUP timers belong to the native run loop, not to `IupLoopStep`.** Under polling, a 100 ms
timer fired 19 times in 2 s with gaps between 64 and 186 ms; the first fire was 243 ms late.
`IupLoopStepWait` does block — on the isolate thread — so it cannot be used from a JS callback
without freezing onde's timers. Timer-driven UI is therefore approximate in a polling design.

## 4. Why a plugin cannot integrate properly

`onde`'s loop is `Driver::next` → `Turn::Wait(timeout)` → `Reactor::wait` (`ln-sched/src/driver.rs`),
and the production reactor is an `mpsc` channel with `recv_timeout`. Only the runtime owns that
object. ADR-0012 deliberately gives a plugin no way in: no host ABI, no vtable, no loader; `onde:ffi`
calls are synchronous on the isolate thread, and callbacks are same-thread only.

So a plugin can call `IupLoopStep` *between* JS turns, and nothing more. It cannot register a wake
source, add a file descriptor to the reactor, or make a UI event end a blocking wait. The
consequences are all visible in the spike:

- an idle GUI must keep a timer alive to keep pumping (~60–125 wakeups/s at 8–16 ms);
- IUP timers jitter (§3.1c);
- the entry shape changes: something must start the pump (`await gui.run()` or a `setInterval`),
  unlike Node's implicit loop;
- the loop can never sleep on a UI event.

This is the real decision point, and it is not about IUP. **A GUI needs the runtime to wait on it.**
That is either a builtin module, which can implement `Reactor`, or a new host surface, which
ADR-0012 §14 already reserves for the day a plugin must call into onde.

## 5. Options

| | What | Effort | Gains | Costs |
|---|---|---|---|---|
| A | **Builtin** `onde:gui`, vendored IUP, polling reactor | M | Owns the loop; no JS pump; one artifact per cell; permission story unchanged | Native code in the runtime (precedent: sqlite, crypto, zlib); 8-cell CI; GTK is a system dependency on Linux; +2.4 MB on macOS |
| B | **Plugin** over a prebuilt IUP dylib | M | No runtime change; independently versioned; exercises ADR-0012 with a demanding plugin | Cooperative pump only: idle wakeups, timer jitter, non-Node entry shape; still ships dylibs per cell |
| C | **Webview** builtin (`wry`/`tao`) | M–L | HTML/CSS UI, the DX JavaScript users expect | Not native widgets; WebKitGTK on Linux; a large Rust dependency tree; a different product |
| D | **Fork upstream 3.32** | L | None that §2 does not already give you | Duplicates the maintained Cocoa/GTK4/Qt work; starts on a superseded API |
| E | **Fork gen2brain's tree** to own the loop API | M + per-driver | An event source a Rust reactor can select on (§6) | You now own a C toolkit across drivers |

## 6. If you fork, the only patch worth owning

Widgets are not the gap. The gap is that IUP exposes `IupLoopStep` (poll) and `IupLoopStepWait`
(block the thread), but not the contract every other toolkit offers a foreign loop: *tell me how
long I may sleep and which descriptor to wait on*. GLib has it (`g_main_context_prepare/query/
check/dispatch`), Qt has `QAbstractEventDispatcher`, IUP hides both.

Two additions, in increasing order of value:

1. `int IupLoopStepTimeout(int ms)` — a bounded blocking step. Enough for a builtin reactor that
   polls at 8–16 ms, and no per-driver work.
2. An event source: an fd on X11/GTK (the X connection, or a GLib wake pipe), a `HANDLE` on Win32
   (`MsgWaitForMultipleObjects`), a `CFRunLoopSource` on Cocoa. Then a Rust `Reactor` can wait on
   both onde completions and UI events, and an idle window costs zero wakeups.

(2) is the patch worth a fork, it is upstreamable to the gen2brain tree, and it is a per-driver
project of roughly a week each to do properly. **After ADR-0014 it turned out to be unnecessary for
Cocoa**: once the runtime can hand a source a deadline and a waker, the plugin runs
`CFRunLoopRunInMode` itself with a `CFFileDescriptor` on the waker — no IUP change at all. The patch
was removed from `examples/gui-counter`. It would still be the right shape for a *poll-based*
integration (GTK on Linux), where the toolkit owns descriptors the runtime could select on.

## 7. Recommendation

1. **Do not fork to get widgets.** The Cocoa driver exists and works; the tree is MIT and active.
2. **If native widgets are the product, make it a builtin** (A), vendoring a pinned gen2brain
   subtree, with a `Reactor` that pumps IUP on a bounded wait. Use `IupStoreAttribute` everywhere;
   keep the binding thin — IUP's string attributes map one-to-one onto a JS object, and the spike's
   40 lines are most of the core.
3. **If the goal is to prove ADR-0012 on a hard plugin, build B first** and publish it as the
   reference plugin, with its pump contract documented as a limitation rather than a feature. It is
   the cheaper experiment and it answers "does the plugin model survive a real toolkit".
4. **Fork only when the loop patch is needed**, and then fork the gen2brain tree (§6), not
   SourceForge's.

## 8. First milestones, if A or B proceeds

| # | Work | Est. |
|---|---|---|
| 1 | Binding core: open/close, dialogs, 8 common controls, callbacks, `IupStoreAttribute` helper, a JS builder for the tree | 1 wk |
| 2 | Loop: bounded-wait reactor (A) or documented JS pump (B); measure idle CPU and timer accuracy | 1 wk |
| 3 | Packaging: dylibs for the four loadable cells, tuckbox catalog entry, `ffi.load` or a new capability | 1 wk |
| 4 | Prove macOS and Windows; Linux through a system GTK | 1 wk |
| 5 | Only if idle wakeups matter: the event-source patch (§6) | per driver |

## 9. What would change this decision

- **The fork dies or the Cocoa driver rots.** Then the choice is wxWidgets (C++, Cocoa-native) or a
  webview, and the builtin argument stands either way.
- **The product wants HTML/CSS.** Then C, not A or B — and the toolkit question disappears.
- **onde grows a host ABI.** A plugin becomes first-class, and the builtin argument weakens to a
  packaging one.
- **A single-platform target.** On macOS only, the Cocoa driver plus a builtin is small and the
  cross-driver cost vanishes.
- **Accessibility is a requirement.** Native widgets inherit VoiceOver, Narrator and Orca; egui and
  Slint do not. That favours IUP over the Rust toolkits, and rules out C only if the webview's
  HTML accessibility is good enough.

## 10. Prerequisites before a GUI plugin (plugin pattern, macOS first)

### 10.1 Already true, measured, no work left

| Prerequisite | Evidence |
|---|---|
| `onde:ffi` can drive Cocoa on the isolate thread | dialog, label, `IupShow`, clean `IupClose`; main thread satisfied because `ln-cli` does not spawn the isolate |
| JS callbacks fire from C, on the isolate thread | 100 ms `IupTimer` callback, `ACTION_CB` |
| A dropped `Callback` stays callable | 20k back-to-back calls then a collection: still returns 12. It leaks, it does not dangle (`ffi-plan.md` §9) |
| Variadic constructors work | `IupVbox(a, b, null)` → `IupGetChildCount` = 2 |
| JS timers have `ref`/`unref` | `setInterval`/`setTimeout` return an object with both |
| No non-system dependencies in the dylib | `otool -L`: AppKit, Foundation, QuartzCore, ImageIO, libobjc, libSystem only |
| Size and signing | 2.36 MB; ad-hoc linker-signed; needs a real signature only for distribution |

### 10.2 Missing, and in dependency order

1. **The binding layer** — the actual week of work. Declarations, a `store()` wrapper that can only
   call `IupStoreAttribute`, a widget builder, a handle registry (`Ihandle*` ↔ JS object), a
   callback registry that closes callbacks on destroy, and error mapping. Rules learned in §3.1:
   never `IupSetAttribute`, never `IupMainLoop`, never `IupLoopStepWait` from a callback.
2. **Pump and lifecycle** — `start()`/`stop()`, a ref'd interval at 16 ms, quit on the last window
   or `app.quit()`, `IupClose` from an exit hook and from SIGINT/SIGTERM, and the `beforeExit`
   interaction. Without this, `Ctrl-C` leaves a half-closed toolkit and the process hangs.
3. **Error model** — IUP attribute typos are silent by design (every name is a string). A binding
   can catch the common ones (a `Proxy` that refuses unknown keys, a list from the class docs) but
   cannot validate everything; the failure mode is a blank control, not a throw.
4. **Packaging** — pin the upstream commit, build universal (`arm64;x86_64`), set `install_name`,
   choose the plugin directory layout, and settle signing: a dylib loaded into a hardened, signed
   `onde` needs the same team or `disable-library-validation`. This is the only item with an ops
   dependency outside the repo.
5. **Installation** — a vendored directory plus a relative `require` works today. `onde:plugin/<id>`,
   the manifest and the tuckbox catalog are ADR-0012 (M12), not implemented. Path first, M12 later.
6. **Permission** — a plugin's `dlopen` is gated by `ffi.load`, so a GUI app either runs without
   `--permission` or with `--allow-ffi`. A GUI app should not need a blanket grant to load its own
   bundled dylib, so this is a product decision the plugin pattern forces early (ADR-0012 §3 and §13
   are the place to answer it).
7. **Testing** — no pixel tests. Assert attributes after a pump (`VISIBLE`, `TITLE`), assert that a
   callback fired N times, and run the same case headless on CI where the window may never appear.
8. **Docs** — the six traps in §3.1 and §10.2, written for whoever writes the second binding.

### 10.3 Three decisions that block code

- **Loop contract.** Pump at 8, 16 or 33 ms, and what quits: last visible window, `app.quit()`, or
  both. 16 ms is the default I would pick.
- **API shape.** Imperative (`iup.dialog({ title, children })`) versus a declarative tree parsed by
  JS. Both are cheap; the second is what IUP's own LED and iup-lua do, and it survives serialization.
- **Installation and permission.** Path-vendored now, M12 later; and whether a bundled plugin's own
  dylib is exempt from `ffi.load`.

## 11. What the pump costs (measured)

| Measurement | Result |
|---|---|
| `IupLoopStep` with nothing due, window open, 20k back-to-back | **11 µs per call** (229 ms total) |
| Idle window, 16 ms pump, 5 s | 312 pumps; 0.24 s user + 0.08 s sys |
| Idle window, 33 ms pump, 5 s | 151 pumps; 0.22 s user + 0.05 s sys |
| Baseline: `onde` idle 5 s, no window | 0.05 s user |

A C shim that owns dispatch (`examples/gui-counter/plugin/shim/gui_shim.c`: one trampoline per
callback kind, message ids instead of per-widget closures, one dispatcher callback) was measured
against the same pump. At 16 ms it cost 0.31 s user + 0.10 s sys per 5 s, against 0.24 s + 0.08 s
without the shim; at 8 ms, 0.37 s + 0.12 s. The shim does not pay for itself in idle CPU — its value
is dispatch, and the difference is within the noise of a back-to-back measurement.

A bounded wait was then added (`IupLoopStepWaitTimeout`, a 20-line Cocoa patch), and the loop sleeps
there instead of waking on a JavaScript interval. Ten times fewer wakes helped, but not tenfold:
16 ms cost 0.34 s user + 0.08 s sys per 5 s; 100 ms cost 0.25 + 0.05; an idle window with no loop at
all costs 0.19 + 0.04, which is startup, not idle. The marginal cost is the wake — about 0.5 ms each
— not the wait, so at the 16 ms an interactive app wants, L2 and L1 are indistinguishable.

ADR-0014 then removed the knob. With a loop source, the runtime hands the plugin the deadline and a
waker, and the plugin waits in the AppKit run loop. Benchmarked on one methodology
(`examples/gui-counter/bench`, 3 s, medians): the source idles at the startup floor (0.25 + 0.05,
22 wakes) where the 8 ms pump costs 0.35 + 0.08 and 372 wakes; under a 20 ms native timer all arms
cost about the same CPU, but the source keeps a 20 ms cadence and a 1.0 ms worst-case dispatch
against the pump's 16–18 ms cadence and 11–12 ms tail. The local IUP patch is gone; the per-driver
work the fork would have paid for lives in the plugin, where the toolkit's owner already is.

Two conclusions. Polling is affordable — a few percent of one core while a window is open and idle —
but it is not free, and halving the pump rate did not halve the cost, so the price is the window
being serviced, not the call itself. An event-driven wait (§6) takes this to zero, which is the one
argument for the fork patch that survives the "it works today" test.

## 12. Order of work

| WP | Work | Gate | Est. |
|---|---|---|---|
| 0 | Contract: pump interval, quit rule, API shape, install and permission decisions (§10.3) | none | 2 d |
| 1 | Binding core: declarations, store wrapper, builder, registries, 8 controls | WP0 | 1 wk |
| 2 | Lifecycle: pump, quit, `IupClose` on exit and signals | WP1 | 2 d |
| 3 | Packaging: pinned build, universal dylib, signing story | WP1 | 2–3 d |
| 4 | Reference app plus the measurements in §11, on macOS arm64 and x86_64 | WP1–3 | 2 d |
| 5 | Installation: vendored path first, `onde:plugin` rule and catalog after M12 | WP4 | 1 wk |
| 6 | Only if idle cost matters: the event-source patch (§6) | WP4 measurements | per driver |

## 13. The Lua binding, as a reference design

Lua has no FFI of its own; "Lua FFI" means LuaJIT. `iuplua` is not FFI at all — it is a generated
C module — so the Lua ecosystem contains both styles, and both are worth reading before writing the
JavaScript one.

**Standard Lua (what `iuplua` is).** A C module compiled against `lua.h` and `iup.h`, linked into
one `.so` per Lua version and platform. Objects are full userdata with metatables; a shared C core
owns userdata creation, attribute access and the callback trampoline. The per-class C files are
*generated* ([generator.lua](https://github.com/LuaDist/iup/blob/master/srclua5/generator.lua)):

```c
static int Label(lua_State *L) {
  Ihandle *ih = IupLabel((char *)luaL_optstring(L, 1, NULL));
  iuplua_plugstate(L, ih);
  iuplua_pushihandle_raw(L, ih);
  return 1;
}
```

then `iuplua_register(L, Label, "Label")` and `iuplua_dofile(L, "label.lua")` — the C side makes
constructors, the Lua side installs the metatable that turns `dlg.title = "x"` into an attribute
call. Five Lua versions and two architectures mean ten binaries for one binding.

**LuaJIT FFI (the style the IUP fork's `bindgen` generates).**
[`examples/bindgen/templates/lua/`](https://github.com/gen2brain/iup-go/tree/main/examples/bindgen/templates/lua)
emits an `ffi.cdef` block for every function, a class table per element (attributes with their ids,
read-only and write-only flags, callbacks with their C signature), an `Element` metatable, and
`iup.Dialog{...}` constructors that go through `IupCreatev`. Two details matter here, because they
were derived independently and agree with §3.1:

- attribute writes go through **`IupSetStrAttribute`**, the copying setter;
- callbacks and string-valued callback results are pinned in `self._refs` so Lua's collector cannot
  free them while IUP holds the pointer.

| | standard Lua C module | LuaJIT FFI | `onde:ffi` |
|---|---|---|---|
| glue | C, compiled per Lua ABI | Lua `ffi.cdef` | JS declarations |
| object | userdata + metatable | cdata + metatable | `Ptr` + JS wrapper |
| strings in | `luaL_checkstring`, must copy or anchor | `const char*` per call | temp buffer per call, must copy |
| callbacks | C trampoline + registry | `ffi.cast`, same thread | `new Callback`, same thread |
| lifetime | `__gc` finalizer | `ffi.gc` | explicit, no finalizer |
| ship cost | 5 Lua versions × 2 arches | one file | one file |

**What to copy, and what not to.** Copy the ergonomics: per-element metatable/`Proxy` sugar so
attributes look like properties, a per-element callback table with a trampoline, table or object
constructors with name-value pairs, and an element map keyed by handle so a callback receives a
stable object. Copy the generation idea too: the fork's `bindgen` already carries the class,
attribute and callback metadata, so the JS declaration table and the attribute whitelist can be
generated from it instead of hand-written for a hundred classes. Do not copy the mechanism: no C
module, no `lua_State` re-entrancy assumptions, no `__gc` reliance (QuickJS finalization is not
deterministic, so destroy is explicit), and never `IupSetAttribute` from a host language whose
strings are temporary.

**One trap neither binding documents.** Callback names are not uniform: a button reads `ACTION`, a
dialog reads `CLOSE_CB`, a timer reads `ACTION_CB`. `IupSetCallback` stores the function pointer
under exactly the given name, and the wrong name is silent — the button simply never fires. The
`examples/gui-counter` prototype shipped dead buttons for this reason until
`IupGetCallback(ih, name)` was compared against what had been stored. The LuaJIT bindgen is immune
because its class metadata carries each class's real callback name and C signature; a hand-written
binding has to copy that table or generate it from the same metadata.

## Appendix: the spike, in full

```js
const ffi = require("onde:ffi");
const IH = ffi.Ptr;
const lib = ffi.dlopen("/tmp/iup-go/iup/external/build/libiup.dylib", {
    IupOpen:           { args: [IH, IH], ret: ffi.i32 },
    IupClose:          { args: [], ret: ffi.voidType },
    IupLabel:          { args: [ffi.cstring], ret: IH },
    IupDialog:         { args: [IH], ret: IH },
    IupTimer:          { args: [], ret: IH },
    IupStoreAttribute: { args: [IH, ffi.cstring, ffi.cstring], ret: ffi.voidType },
    IupSetCallback:    { args: [IH, ffi.cstring, IH], ret: IH },
    IupShow:           { args: [IH], ret: ffi.i32 },
    IupLoopStep:       { args: [], ret: ffi.i32 },
});
lib.symbols.IupOpen(null, null);
const dlg = lib.symbols.IupDialog(lib.symbols.IupLabel("onde:ffi -> IUP"));
lib.symbols.IupStoreAttribute(dlg, "TITLE", "onde + IUP");
const timer = lib.symbols.IupTimer();
lib.symbols.IupStoreAttribute(timer, "TIME", "100");
lib.symbols.IupSetCallback(timer, "ACTION_CB", new ffi.Callback(() => -2, { args: [IH], ret: ffi.i32 }).ptr);
lib.symbols.IupStoreAttribute(timer, "RUN", "YES");
lib.symbols.IupShow(dlg);
const deadline = Date.now() + 3000;
while (Date.now() < deadline) lib.symbols.IupLoopStep();
```

The full runnable scripts (`spike3.js`, `pump.js`) are in `/tmp/iup-spike/` on the machine that ran
them, not in this repository.
