# gui-counter

A prototype of a native GUI plugin for onde: a dylib, a glue, and one app.

The plugin is not a runtime feature. There is no `onde:plugin/<id>` rule yet (ADR-0012, M12), so
`app.js` requires the glue by path and the glue `dlopen`s the dylib through `onde:ffi`. That is the
whole mechanism.

## Build

macOS only for now, and the Cocoa driver only.

```sh
./plugin/build-iup.sh          # clones gen2brain/iup-go at a pinned commit and builds
./plugin/build-iup.sh          # after the first run it reuses plugin/.build/iup-go
ARCHS="arm64;x86_64" ./plugin/build-iup.sh   # universal
```

Requires `cmake`, `git` and the Xcode command line tools. The build takes about 20 s and produces a
2.4 MB `plugin/lib/libiup.dylib` that links only system frameworks.

The dylib is not committed: `plugin/lib/` and `plugin/.build/` are ignored.

## Run

```sh
./target/debug/onde examples/gui-counter/app.js
```

A 120×160 window opens with a count and three buttons. Close the window or press Ctrl-C to quit.

## What it exercises

| Piece | Where |
|---|---|
| `onde:ffi` declarations, callbacks, varargs constructors | `plugin/iup.js` |
| `IupStoreAttribute` for every string (the C setter does not copy) | `plugin/iup.js` `setAttribute` |
| Property sugar (`el.title = "3"`, `el.onClick = fn`) via a `Proxy` | `plugin/iup.js` `proxy` |
| A loop source: the runtime owns the wait (ADR-0014) | `plugin/iup.js` `run`, `plugin/shim/gui_wait.m` |
| Quit on last window, teardown on Ctrl-C | `plugin/iup.js` `quit` |
| Handle and callback registries, closed on destroy | `plugin/iup.js` `Element`, `state.callbacks` |
| One dispatcher, handlers as messages (C shim) | `plugin/shim/gui_shim.c`, `gui.dispatch`, `Msg` in `app.js` |
| The counter itself | `app.js` |

## Typed attributes

IUP's vocabulary is strings, and a typo in one is a silently ignored attribute — the control just
does not do what you asked. The glue therefore exposes the enum-valued attributes as sealed variants,
the JavaScript spelling of a Rust enum:

| Enum | Variants |
|---|---|
| `gui.Align` | `Left`, `Center`, `Right` |
| `gui.Expand` | `No`, `Yes`, `Horizontal`, `Vertical`, `HorizontalFree`, `VerticalFree` |
| `gui.Resize` | `No`, `Yes` |

```js
gui.label("0", { align: gui.Align.Center });
value.set("EXPAND", gui.Expand.Horizontal);
window.get("ALIGNMENT");   // → gui.Align.Center, decoded back to the variant
```

Each variant stringifies to its IUP value (`String(gui.Align.Center) === "ACENTER"`), so encoding
costs nothing. The type is enforced at the boundary: a variant of the wrong enum, or a bare string
where an enum belongs, throws a `TypeError` naming the accepted variants instead of setting a
silently wrong attribute. Booleans encode as `YES`/`NO`; attributes with no enum in the table (for
example `FONT` or a custom name) still accept strings, which is the escape hatch.

## Messages instead of closures

The C shim turns per-widget JavaScript closures into tags. `gui_on(element, callback, msg)` stores a
message id and installs one trampoline per callback kind; `gui_dispatch(fn)` installs the single
JavaScript callback the shim ever calls. The app registers one handler for everything:

```js
const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Reset: 3, Close: 4 });

gui.button("+", { onClick: Msg.Inc });     // data, not a closure
gui.dispatch((msg) => { /* update the model */ });
```

What this buys is dispatch, not sleeping — and since ADR-0014 the shim *queues* instead of calling
JavaScript inline. The drain is a normal loop turn, so an application callback never runs inside
IUP’s dispatch or inside the reactor’s wait.

## The loop source

`gui.run()` no longer pumps. It registers a source with `onde:loop`:

```js
const source = loop.register({
    wait: (ms, waker) => shim.gui_wait_until(ms, waker),   // CFRunLoopRunInMode + CFFileDescriptor
    drain: () => shim.gui_drain(),                          // one dispatcher call per queued message
});
```

The runtime computes the deadline — the next JavaScript timer, or nothing at all — hands it to the
wait with a waker descriptor, and turns a queued message into a drain turn. An I/O completion can
cut a wait with no deadline short through the waker. There is no IUP fork diff and no local patch:
the wait is `CFRunLoopRunInMode`, and the waker is a `CFFileDescriptor` the plugin installs itself.

Measured on an idle window, 5 s per run:

| run | CPU | JavaScript timer jitter |
|---|---|---|
| window, no loop at all | 0.20 s user + 0.05 s sys | — |
| source, one 5 s deadline | 0.24 + 0.05 | — |
| source, 100 ms timer | 0.30 + 0.06 | 99–101 ms |

The first row is startup (dyld, `IupOpen`, first show), so the marginal cost of an idle window is a
few hundredths of a second, and a real deadline costs roughly one wake per timer. That is the number
the old pump could not reach: L2 at a 100 ms interval was 0.34 + 0.08 with 86–105 ms jitter, and L1
at 16 ms was 0.31 + 0.10, because both paid a fixed wake per interval whether anything had happened
or not.

## Benchmark

One methodology, one binary — `./bench/run.sh` (4 reps of 4 s, medians; each run discards its first
0.5 s so the first draw does not skew the tail). Two arms: the startup floor (a window with no loop
at all) and the loop source, idle and with a 20 ms native IUP timer. `wakes` counts blocking waits;
the timer and latency numbers come from the shim, which timestamps every queued message.

| arm | tick | user | sys | wakes | ticks | tick median | tick max | dispatch avg | dispatch max |
|---|---|---|---|---|---|---|---|---|---|
| floor | - | 0.14 | 0.03 | 0 | 0 | - | - | - | - |
| source | - | 0.17 | 0.04 | 5 | 0 | - | - | - | - |
| source | 20 | 0.28 | 0.10 | 377 | 200 | 20 | 64 | 0.36 | 3.74 |

Idle is within 0.03 s of the floor over 4 s, and after the warmup the source wakes five times; the
cadence is exactly the requested 20 ms; dispatch averages 0.4 ms with a tail under 4 ms. Wakes (377)
exceed timer fires (200) because re-arming the waker on every wait produces some redundant turns —
the remaining slack, and the next thing to shave.

### Is the floor an option?

No. The floor arm creates a window and never services it: no draw, no click, no close. It is the
lower bound for process startup and teardown, not a usable architecture. Measuring across durations
with the same teardown:

| duration | floor | source |
|---|---|---|
| 3 s | 0.16 s | 0.16 s |
| 30 s | 0.16 s | 0.18 s |

The source's curve is flat — 27 extra seconds cost about 0.02 s — so idle marginal cost is ~0 and the
gap to the floor is measurement noise. The floor is still not a baseline for a working window: it
never draws, never dispatches, and never tears down a live source.

The JS-pump arms this benchmark used to carry were removed when `onde:loop` merged and the binding
dropped its fallback; their numbers (16–18 ms cadence from quantizing to the pump tick, 11–12 ms
dispatch tail, 0.35–0.37 s CPU) are preserved in git history at `6dda104`.

The benchmark earned its keep three times: `CFRunLoopRunInMode` starves NSTimers (`NSRunLoop` does
not), a `CFFileDescriptor` callback is one-shot and must be re-armed on every wait, and a drain that
ran JavaScript while holding the source registry panicked when the handler unregistered its own
source — the window-close path. All three were invisible to a click-only test. A fourth came from
rapid clicking, which is a benchmark of a different kind: see item 6.

## Seven things that are easy to get wrong

1. **`IupSetAttribute` does not copy its value.** From JavaScript the string is a temporary, so the
   attribute dangles. This module does not even declare the symbol; every write goes through
   `IupStoreAttribute`.
2. **Callback names are not uniform.** A button reads `ACTION`, a dialog reads `CLOSE_CB`, a timer
   reads `ACTION_CB`. `IupSetCallback` stores the pointer under the exact name, and a wrong name is
   silent: the button simply never fires. `plugin/iup.js` keeps the map; `callbackDebug()` compares
   what was stored with what `IupGetCallback` reads back.
3. **Never pump.** Polling `IupLoopStep` from a timer costs a wake per tick; the loop source sleeps
   until the runtime's deadline or the waker, and `onde:loop` is required — the binding has no
   fallback pump.
4. **Teardown belongs to a turn, not to dispatch.** The trampolines queue and return; `quit()` runs
   from the drain (or a timer), never from inside `IupLoopStep`, so `IupClose` is not a
   use-after-free.
5. **Callbacks leak unless closed.** `ffi.Callback` has no finalizer; the glue closes each one on
   destroy and on quit.
6. **Events queue while JavaScript runs.** A click that arrives during a drain sits in `NSApp`'s
   queue, and the run loop's event source does not signal for it — so without a flush before
   sleeping, delivery stalls until an unrelated wake and then arrives in a burst. This is what
   rapid clicking exposed: multi-second gaps between trampolines while every drain was 2–6 ms.
   `gui_wait_until` now calls `IupFlush()` before blocking and after the run loop returns.
7. **A `TITLE` write resets a label's cell style.** The Cocoa driver replaces attributed text with a
   plain string, dropping the font and paragraph style; and IUP skips a setter whose value is
   unchanged, so re-setting the same `FONT` does nothing. The binding clears then re-applies `FONT`
   and `ALIGNMENT` after every `TITLE` write, which restores both. Size the font to the space the
   window actually gives the label: in a 150 pt window the two button rows and margins leave about
   38 pt, so a 56 pt font was squeezed and could not display fully — 32 pt fits.

## Known limits

- macOS/Cocoa only, pinned to gen2brain's fork at `f510b34` (IUP 4.1.0).
- The idle cost is per wake, not per poll (measured); at a 16 ms wait it is about 0.15 s of CPU per
  5 s of idle time, and only an event-source API removes it
  (`docs/research/iup-gui-plugin.md` §11).
- The shim dispatches events; the bounded wait is a local patch to IUP (`plugin/patches`), not
  upstream API.
- Four widgets: dialog, label, button, hbox/vbox. No images, lists, frames, menus or LED layouts.
- IUP sizes are in pixels of the native driver, so a Retina display shows half the value in points;
  the test app sizes buttons explicitly for that reason.
- `ondelua`-style finalizers do not exist here: `destroy()` is explicit.
