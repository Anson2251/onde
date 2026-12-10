# Native GUI Plugin (`@onde/gui-iup`)

`@onde/gui-iup` is `onde`'s first-party native desktop GUI plugin, built on
[IUP 4.1.0 (`gen2brain/iup-go`, MIT)](https://github.com/gen2brain/iup-go), `onde:ffi`,
`onde:loop`, and `onde:plugin`.

- **Specifier:** `require("gui-iup")`, `require("@onde/gui-iup")`, or `require("onde:plugin/@onde/gui-iup")` (and ESM `import`)
- **Package format:** `onde-plugin/1` (`.tar.zst` archive installed via `tuckbox plugin`)
- **Permission gate:** `--allow-ffi` + `--allow-fs-read=<project>` when running with `--permission`
- **Design records:** [ADR-0017](adr/0017-gui-plugin.md) · [gui-plugin-plan.md](gui-plugin-plan.md) · [ADR-0018](adr/0018-gui-canvas-and-surface.md) · [gui-surface-spec.md](gui-surface-spec.md)
- **Widget reference:** [docs/gui-widgets.md](gui-widgets.md) (all 50 widgets, props, enums, events, CSS-styled `surface`, and examples)
- **Beginner tutorial:** [docs/gui-guide.md](gui-guide.md) (step-by-step introduction to MVU and `gui.factory`) · [examples/gui-todo/](../examples/gui-todo/README.md)

## Platform Status

| Platform | Target(s) | Backend | Status |
| --- | --- | --- | --- |
| **macOS** | `aarch64-apple-darwin`, `x86_64-apple-darwin` | Cocoa (`AppKit` / `NSRunLoop`) | **Supported (Phase 1)** — single ~1.5 MB `libonde_gui.dylib`, zero non-system deps |
| **Linux** | `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | GTK4 / GTK3 (`GMainContext` + `poll`) | Deferred (Phase 2) |
| **Windows** | `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` | Win32 (`MsgWaitForMultipleObjects`) | Deferred (Phase 3, after `onde` Windows port) |

## Quickstart

### 1. Build & pack from source (macOS)

Requires `cmake`, `git`, and the Xcode Command Line Tools:

```sh
./packages/gui-iup/scripts/pack.sh --build
```

This fetches `gen2brain/iup-go` at its pinned commit, builds static `libiup.a`, links it with the
portable C shim and `gui_wait_cocoa.m` into `packages/gui-iup/lib/libonde_gui.dylib`, and writes
`dist/plugins/onde-gui-iup-0.1.0-<target>.tar.zst`.

### 2. Install into a project via `tuckbox plugin`

```sh
onde /path/to/tuckbox/bin/tuckbox.js plugin add \
  /path/to/dist/plugins/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst
```

### 3. Write an app

`@onde/gui-iup` offers **both declarative (`h`, `mount`, `app`, `factory`) and imperative** APIs
on top of the **single** native `ffi.Callback` dispatcher (zero per-widget `libffi` trampolines,
zero re-entrancy).

#### Declarative MVU (`gui.app` + `h`)

```js
"use strict";
const gui = require("onde:plugin/@onde/gui-iup");
const { h } = gui;

const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Reset: 3 });

const app = gui.app({
    init: () => ({ count: 0 }),
    update(model, msg) {
        if (msg === Msg.Inc) return { count: model.count + 1 };
        if (msg === Msg.Dec) return { count: model.count - 1 };
        if (msg === Msg.Reset) return { count: 0 };
        return model;
    },
    view(model) {
        return h.dialog({ title: "Counter", size: "240x150", margin: "12x12", resizable: false }, [
            h.vbox({ gap: 8 }, [
                h.label(String(model.count), { font: "Helvetica, 32", align: "center", expand: "horizontal" }),
                h.hbox({ gap: 8, expand: "horizontal" }, [
                    h.button("−", { size: "x36", expand: "horizontal", onClick: Msg.Dec }),
                    h.button("+", { size: "x36", expand: "horizontal", onClick: Msg.Inc }),
                ]),
                h.button("Reset", { size: "x36", expand: "horizontal", onClick: Msg.Reset }),
            ]),
        ]);
    },
});

app.done.then((code) => process.exit(code));
```

#### Dynamic Collection Factory (`gui.factory`)

For dynamic lists/rows where each item owns local state and mutations (`push`, `unshift`, `insert`,
`removeAt`, `removeByKey`, `updateByKey`, `move`, `sync`, `clear`) should patch **only** the
affected native widget without re-rendering siblings:

```js
const TodoRow = gui.factory({
    key: (item) => item.id,
    init: (data) => ({ ...data }),
    update(item, msg, ctx) {
        if (msg === "toggle") return { ...item, done: !item.done };
        if (msg === "remove") { ctx.remove(); return item; }
        return item;
    },
    view(item, ctx) {
        return h.hbox({ gap: 6, expand: "horizontal" }, [
            h.toggle(item.title, { checked: item.done, expand: "horizontal", onChange: () => ctx.send("toggle") }),
            h.button("×", { onClick: () => ctx.send("remove") }),
        ]);
    },
});

const todos = TodoRow.mount({ container: "vbox", gap: 4, expand: "horizontal" });
todos.push({ id: 1, title: "Ship plugin", done: false });
// Drop `todos` straight into h.scroll(todos) / h.vbox([header, todos]) or gui.vbox([header, todos.element])
```

#### Imperative style (inline closures or `Msg` dispatch)

```js
"use strict";
const gui = require("onde:plugin/@onde/gui-iup");

let count = 0;
const countLabel = gui.label("0", { font: "Helvetica, 28", align: "center", expand: "horizontal" });

const win = gui.dialog({
    title: "Counter",
    size: "220x120",
    margin: "12x12",
    children: [
        countLabel,
        gui.hbox([
            gui.button("−", { expand: "horizontal", onClick: () => { count -= 1; countLabel.title = String(count); } }),
            gui.button("+", { expand: "horizontal", onClick: () => { count += 1; countLabel.title = String(count); } }),
        ], { gap: 8, expand: "horizontal" }),
    ],
});

gui.show(win);
gui.run().then((code) => process.exit(code));
```

See [examples/gui-counter/](../examples/gui-counter/README.md) for runnable imperative, Tier-1
controls, and declarative MVU + factory demos.

## API Reference

### Lifecycle & Event Loop

- **`gui.open()`** — Lazily called by widget constructors; idempotent. Initializes IUP and enables
  `UTF8MODE="YES"` and `UTF8MODE_FILE="YES"`.
- **`gui.run(options?) -> Promise<number>`** — Registers `@onde/gui-iup` as the `onde:loop`
  blocking source and returns a promise resolved by `gui.quit(code)`.
  - `quitOnLastWindow` (default `true`): calls `gui.quit(0)` automatically when the last tracked
    dialog closes.
  - `handleSignals` (default `true`): attaches `SIGINT` / `SIGTERM` listeners that call
    `gui.quit(0)` and removes them on teardown.
- **`gui.quit(code = 0)`** — Unregisters the loop source, destroys open dialogs, closes the single
  dispatcher `ffi.Callback`, calls `gui_close()`, and resolves `gui.run()`. Safe to call from
  inside an event handler (teardown defers until the active dispatch frame unwinds).
- **`gui.close()`** — Tears down IUP and registered handles when `gui.run()` is not active.
- **`gui.show(el)` / `gui.popup(el, x?, y?)`** — Shows a dialog or displays a modal dialog.
- **`gui.version()`** — Returns the linked IUP version string (e.g. `"4.1.0"`).

### Event Dispatch & Close Veto

- **`gui.enum(name, variants)`** — Creates a frozen branded enum. Positive integers (`>= 1`) act
  as Elm-style message tags for `gui.dispatch((msg, ev) => ...)`.
- **`el.on(event, handlerOrMsg)` / `el.off(event)`** — Attaches or removes an event handler. Event
  names are validated against a canonical per-widget table (e.g. `click`, `change`, `close`,
  `resize`, `key`, `tick`, `select`, `dblclick`, `tabchange`); unknown names throw `TypeError`.
- **Event payload `ev`:** `{ target, callback, arg1, arg2 }` plus contextual fields (`ev.checked`
  for toggles, `ev.index` / `ev.selected` for lists, `ev.key` for `K_ANY`, `ev.width` / `ev.height`
  for `RESIZE_CB`, `ev.index` / `ev.previousIndex` for `TABCHANGEPOS_CB`).
- **Close veto:** Returning `false` or `gui.constants.IUP_IGNORE` from a dialog's `onClose`
  handler prevents the window from closing; otherwise the dialog is destroyed cleanly.

### Tier-1 Widgets

See [docs/gui-widgets.md](gui-widgets.md) for the complete widget-by-widget reference (imperative & `h.*` signatures, props, enums, events, and examples).

| Category | Constructors |
| --- | --- |
| **Containers & layout** | `dialog`, `vbox`, `hbox`, `grid`, `zbox`, `multiBox`, `cbox`, `radio`, `frame`, `scroll`, `expander`, `sbox`, `backgroundBox`, `detachBox`, `popover`, `tabs`, `split`, `fill`, `space` |
| **Controls** | `label`, `button`, `text`, `toggle`, `list`, `progress`, `slider`, `separator`, `link`, `datePick`, `calendar`, `tree`, `table`, `dial`, `colorBar`, `colorBrowser` |
| **Menus & system dialogs** | `menu`, `submenu`, `item`, `menuSeparator`, `fileDialog`, `messageDialog`, `colorDialog`, `fontDialog`, `progressDialog` |
| **System & non-visual** | `timer`, `clipboard`, `tray`, `notify` |

Every widget returns a `Proxy` over `Element`:
- Methods: `.get(attr)`, `.set(attr, value)`, `.on(event, fnOrMsg)`, `.off(event)`,
  `.append(child)`, `.detach()`, `.refresh()`, `.show()`, `.showXY(x, y)`, `.popup(x, y)`,
  `.hide()`, `.destroy()`.
- Property aliases: `title`, `text`, `value`, `visible`, `active`, `size`, `font`, `expand`,
  `align`, `gap`, `margin`, `tip`, `checked` (on `toggle`), and `on*` event setters.

### Declarative UI & Factory API

- **`gui.h(type, props?, ...children)`** — Creates plain JSON-serializable VNode descriptors
  (`{ type, key, props, children }`), ignoring falsy children and flattening nested arrays. Supports
  function components (`h(MyCard, props, children)`) and shorthands (`h.dialog`, `h.vbox`,
  `h.hbox`, `h.grid`, `h.frame`, `h.scroll`, `h.tabs`, `h.split`, `h.label`, `h.button`, `h.text`,
  `h.toggle`, `h.list`, `h.progress`, `h.slider`, `h.menu`, `h.submenu`, `h.item`, `h.fill`,
  `h.space`, `h.separator`, `h.menuSeparator`).
- **`gui.mount(vnode)`** — Mounts a VNode tree into native IUP widgets and returns
  `{ root, update(nextVNode), destroy() }`. Only changed attributes/events are written to IUP
  (preserving `text` caret/focus), and keyed/positional child changes patch via `IupInsert` +
  `IupMap` + `IupDetach` + `IupDestroy` + `IupRefresh`.
- **`gui.app({ init, update, view, onClose?, show?, quitOnLastWindow?, handleSignals? })`** —
  Elm-style MVU over `mount()` + `gui.dispatch()` + `gui.run()` with microtask-batched re-renders.
  Returns `{ send(msg), getModel(), mount, quit(code), done }`.
- **`gui.factory({ key?, init?, syncItem?, update?, view, container?, props?, onOutput? })`** —
  Creates a reusable keyed collection factory (`blueprint.mount(options?)`). Live instances expose
  `.element`, `.length`, `.items`, `.keys()`, `.getAt()`, `.getByKey()`, `.onChange()`, `.push()`,
  `.unshift()`, `.insert()`, `.removeAt()`, `.removeByKey()`, `.updateAt()`, `.updateByKey()`,
  `.move()`, `.sync()`, `.clear()`, and `.destroy()`.

### Strict Typed Properties & String-Literal Enums

Every widget proxy validates property writes against a strict whitelist (`title`, `text`, `value`,
`size`, `rastersize`, `minSize`, `maxSize`, `font`, `expand`, `align`, `orientation`, `visible`,
`active`, `resizable`, `shrink`, `topmost`, `gap`, `margin`, `tip`, `checked`, `readonly`,
`password`, `placeholder`, `tabTitle`, `min`, `max`, `step`, `on*`). Unknown property writes (e.g.
`el.expnd = ...`) throw `TypeError`; use `el.set(attr, val)` / `el.get(attr)` for raw IUP
attributes. By default, dialogs automatically enforce a native minimum window size (`MINSIZE`)
computed from their content's natural size + window decorations so users cannot drag-resize smaller
than the widgets (opt out with `shrink: true`, or set a larger floor with `minSize: "400x360"`).
Full TypeScript definitions ship in `index.d.ts`.

Enum-valued attributes accept canonical lowercase string literals **or** the matching enum
constants (`"horizontal" === gui.Expand.Horizontal`) and throw `TypeError` on typos:

- **`gui.Align`**: `"left"` | `"center"` | `"right"` | `"top"` | `"bottom"`
- **`gui.Expand`**: `"no"` | `"yes"` | `"horizontal"` | `"vertical"` | `"horizontalFree"` | `"verticalFree"`
- **`gui.Resize`**: `"no"` | `"yes"`
- **`gui.Orientation`**: `"horizontal"` | `"vertical"`
- **`gui.DialogType`**: `"open"` | `"save"` | `"dir"` (for `fileDialog`)
- **`gui.MessageType`**: `"info"` | `"error"` | `"warning"` | `"question"` (for `messageDialog`)
- **`gui.MessageButtons`**: `"ok"` | `"okCancel"` | `"retryCancel"` | `"yesNo"` | `"yesNoCancel"`

### Diagnostics

`gui.diagnostics` exposes `latency()`, `resetLatency()`, `wakes()`, `resetWakes()`,
`signalWrites()`, `queueCount()`, and `libPath`.

## Architecture & Performance Notes

- **Zero polling loop:** `gui.run()` hands the `onde:loop` deadline and waker pipe to
  `gui_wait_until(ms, waker, signal)`. On macOS, `gui_wait_cocoa.m` watches the waker via a
  `CFFileDescriptor` inside `NSRunLoop`, sleeping at the startup CPU floor (~1 idle wake/s) while
  servicing `setTimeout`, `fs.promises`, sockets, and native `IupTimer`s with sub-millisecond
  dispatch latency (~0.03–0.06 ms median/max on Apple Silicon).
- **Safe attribute storage:** `IupSetAttribute` is intentionally omitted from FFI bindings because
  it retains raw pointers to temporary FFI strings; all writes use `IupStoreAttribute`.
- **Running tests:**
  ```sh
  ./packages/gui-iup/test/run.sh
  ```
  Runs headless unit tests, concurrent `onde:loop` integration tests, and end-to-end
  `tuckbox plugin` + `--permission` verification.
