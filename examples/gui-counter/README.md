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

One methodology, one binary, three arms — `./bench/run.sh` (3 reps of 3 s, medians). Each arm runs
idle and with a 20 ms native IUP timer. `wakes` counts loop iterations that block or poll; the timer
and latency numbers come from the run itself (the shim timestamps every queued message).

| arm | tick | user | sys | wakes | ticks | tick median | tick max | late median | dispatch avg | dispatch max |
|---|---|---|---|---|---|---|---|---|---|---|
| floor | - | 0.20 | 0.04 | 0 | 0 | - | - | - | - | - |
| pump-16 | - | 0.31 | 0.07 | 187 | 0 | - | - | - | - | - |
| pump-16 | 20 | 0.35 | 0.07 | 187 | 148 | 16 | 33 | 2 | 0.21 | 12.61 |
| pump-8 | - | 0.35 | 0.08 | 372 | 0 | - | - | - | - | - |
| pump-8 | 20 | 0.37 | 0.08 | 372 | 148 | 18 | 28 | -7 | 0.10 | 11.12 |
| source | - | 0.25 | 0.05 | 22 | 0 | - | - | - | - | - |
| source | 20 | 0.36 | 0.10 | 314 | 149 | 20 | 30 | -2 | 0.36 | 1.02 |

### Is the floor an option?

No. The floor arm creates a window and never services it: no draw, no click, no close. It is the
lower bound for process startup and teardown, not a usable architecture. Measuring across durations
with the same teardown makes the difference explicit:

| duration | floor | source |
|---|---|---|
| 3 s | 0.25 s | 0.32 s |
| 30 s | 0.26 s | 0.32 s |

The source's curve is flat: 27 extra seconds cost nothing measurable, and the wake count does not
scale (22 wakes in a 30 s run against 53 in 3 s — they are startup transients, not a heartbeat). The
fixed ~0.06 s is the first draw and run-loop setup that the floor skips by never servicing the
window. Idle marginal cost is therefore zero; the remaining gap is the price of a window that works.

Read the main table in three parts. **Idle:** the source sits at the startup floor (22 wakes in 3 s against 187
and 372), which is the whole point of ADR-0014. **Cadence:** with a 20 ms timer the pumping arms
report a 16–18 ms median — the pump quantizes the event to its own tick — while the source reports
20 ms. **Latency:** the source's dispatch is slightly slower on average (0.36 ms against 0.10 ms:
a completion turn instead of an inline call) but its tail is 1.0 ms against 11–12 ms, because a
queued message never waits for the next tick. Under a stream of native events the CPU is a wash;
the source buys accuracy and a bounded tail, not throughput.

The benchmark earned its keep twice. `CFRunLoopRunInMode` does not service NSTimers the way
`NSRunLoop` does — the first attempt starved every timer behind the deadline — and a
`CFFileDescriptor` callback is one-shot: without re-arming it on every wait, the waker went deaf
after three fires and the queue grew silently. Both are now fixed, and both were invisible to a
click-only test.

## Six things that are easy to get wrong

1. **`IupSetAttribute` does not copy its value.** From JavaScript the string is a temporary, so the
   attribute dangles. This module does not even declare the symbol; every write goes through
   `IupStoreAttribute`.
2. **Callback names are not uniform.** A button reads `ACTION`, a dialog reads `CLOSE_CB`, a timer
   reads `ACTION_CB`. `IupSetCallback` stores the pointer under the exact name, and a wrong name is
   silent: the button simply never fires. `plugin/iup.js` keeps the map; `callbackDebug()` compares
   what was stored with what `IupGetCallback` reads back.
3. **Never pump.** Polling `IupLoopStep` from a timer costs a wake per tick; the loop source sleeps
   until the runtime’s deadline or the waker. The shim keeps `gui_step` only as a fallback for a
   runtime without `onde:loop`.
4. **Teardown belongs to a turn, not to dispatch.** The trampolines queue and return; `quit()` runs
   from the drain (or a timer), never from inside `IupLoopStep`, so `IupClose` is not a
   use-after-free.
5. **Callbacks leak unless closed.** `ffi.Callback` has no finalizer; the glue closes each one on
   destroy and on quit.
6. **A `TITLE` write resets a label's cell style.** The Cocoa driver replaces attributed text with a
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
