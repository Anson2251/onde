# Getting Started with Native GUIs (`@onde/gui-iup`)

This tutorial walks you step by step from your first native desktop window to interactive apps in
JavaScript with **`onde`** and **`@onde/gui-iup`**—no bundler, no JSX compiler, and no embedded
browser. Your app renders native OS controls (Cocoa on macOS) from a ~1.5 MB native plugin (~690 KB
compressed `.tar.zst`) and sleeps at near-zero CPU when idle.

> **Looking for a specific widget, prop, or event payload?** Jump to the per-category
> [GUI Widget Reference](../reference/gui/README.md) (organized by topic:
> [Basics](../reference/gui/basics.md), [Lists & Ranges](../reference/gui/lists.md),
> [Table & Tree](../reference/gui/data.md), [Colors](../reference/gui/colors.md),
> [Layouts](../reference/gui/layouts.md), [Menus & System](../reference/gui/system.md),
> [Canvas & Surface](../reference/gui/surface.md)).

---

## 1. Setup (macOS)

Build & pack `@onde/gui-iup`, then install it into your project folder with `tuckbox plugin`:

```sh
# From the onde repository root:
./packages/gui-iup/scripts/pack.sh --build

# In a new app directory:
mkdir my-app && cd my-app
printf '{"name":"my-app","version":"1.0.0"}\n' > package.json
/path/to/onde /path/to/tuckbox/bin/tuckbox.js plugin add \
  /path/to/dist/plugins/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst
```

Any script inside `my-app/` can now import the plugin with:

```js
const gui = require("gui-iup");
```

*(You can also use `require("@onde/gui-iup")` or `require("onde:plugin/@onde/gui-iup")` if two
installed plugins ever share a short name.)*

---

## 2. Your First Window

`@onde/gui-iup` offers two ways to build UI on the same native backend:

- **Imperative (`gui.*`):** Create widgets directly and mutate their properties (`label.title = "..."`). Great for small tools and one-off dialogs.
- **Declarative MVU (`gui.app` + `h.*`):** Describe what the window should look like for your current state, and let `@onde/gui-iup` update only what changed. Great for real apps.

### Imperative Version (`hello-imperative.js`)

```js
"use strict";
const gui = require("gui-iup");

const greeting = gui.label("Hello, world!", { align: "center", expand: "horizontal" });
const quitBtn = gui.button("Quit", {
    expand: "horizontal",
    onClick: () => gui.quit(0),
});

const dlg = gui.dialog({
    title: "Hello",
    size: "260x110",
    margin: "12x12",
    children: [gui.vbox([greeting, quitBtn], { gap: 8 })],
});

dlg.show();
gui.run().then((code) => process.exit(code));
```

### Declarative Version (`hello.js`)

```js
"use strict";
const gui = require("gui-iup");
const { h } = gui;

const app = gui.app({
    init: () => ({ name: "world" }),
    // `ctx` provides `ctx.send(msg)` (update state) and `ctx.quit(code)` (exit app):
    view(model, ctx) {
        return h.dialog({ title: "Hello", size: "260x110", margin: "12x12" }, [
            h.vbox({ gap: 8 }, [
                h.label(`Hello, ${model.name}!`, { align: "center", expand: "horizontal" }),
                h.button("Quit", { expand: "horizontal", onClick: () => ctx.quit(0) }),
            ]),
        ]);
    },
});

app.done.then((code) => process.exit(code));
```

Run either file with `/path/to/onde hello.js`.

Two layout basics to remember right away:
- **`expand`** controls how a widget stretches inside its parent box: `"no"` (natural size, default
  for buttons), `"horizontal"`, `"vertical"`, or `"yes"` (both axes).
- **`size`** uses `"WxH"` in logical pixels: `"260x110"` sets both, `"120x"` sets width only, and
  `"x36"` sets height only.
- Typos in JS widget props (`btn.expnd = "horizontal"` or `expand: "horizontl"`) throw a `TypeError`
  immediately so mistakes are caught early.

---

## 3. How `h.*` Signatures Work (4 Simple Rules)

Every declarative helper on `h` follows one of **four** predictable shapes—you never have to guess:

| Category | Signature | Examples |
| --- | --- | --- |
| **1. Multi-child containers** | `(props?, children[])` or `(children[])` | `h.dialog({ title }, [...])`, `h.vbox({ gap: 8 }, [...])`, `h.hbox([...])`, `h.grid`, `h.tabs`, `h.zbox`, `h.multiBox`, `h.cbox` *(plus `h.menu(children[])` which takes only `children[]`)* |
| **2. Single-child containers** | `(props?, child)` or `(child, props?)` | `h.frame({ title }, child)`, `h.scroll(child, { expand: "yes" })`, `h.radio(child)`, `h.expander`, `h.sbox`, `h.backgroundBox`, `h.detachBox`, `h.popover` |
| **3. Text-first controls** | `(text, props?)` or `(props)` | `h.label("Hi", { align: "center" })`, `h.button("Save", { onClick })`, `h.toggle`, `h.item`, `h.surface` |
| **4. Props-only / leaf controls** | `(props?)` | `h.text({ value })`, `h.list({ items })`, `h.slider({ min, max })`, `h.progress`, `h.table`, `h.tree`, `h.canvas`, `h.space({ size })` *(and 0-arg `h.fill()`, `h.separator()`, `h.menuSeparator()`)* |

Only three helpers take a special extra argument because their native widget requires fixed slots:
- `h.split(props, firstChild, secondChild)` — always two panes (pass `{}` or `null` if no props, or use `h.split([firstChild, secondChild], props?)`).
- `h.submenu(title, menuChild, props?)` — submenu label plus its `h.menu(...)`.
- `h.link(url, title?, props?)` — URL plus optional display caption.

---

## 4. Managing State with MVU (Model–View–Update)

In an imperative app, a single user click often forces you to remember 4–5 manual updates (change a
label, disable a button, update a progress bar, save state). **MVU** replaces that with a single
one-way loop:

```text
   ┌────────────────────────────────────────────┐
   │                                            │
   ▼                                            │
 Model ──► view(model, ctx) ──► Native Widgets  │
   ▲                                  │         │
   │                                  ▼         │
   └── update(model, msg) ◄──── ctx.send(msg) ──┘
```

1. **Model:** A plain object holding your app's state (`init: () => ({ ... })`). Never mutate
   `model` in place—always return a new object (`{ ...model, count: model.count + 1 }`).
2. **View:** `view(model, ctx)` returns the `h.*` tree for the current `model`. `@onde/gui-iup`
   diffs it against the previous render and updates only the native attributes that changed.
3. **Update:** `update(model, msg)` receives the current `model` and the exact `msg` passed to
   `ctx.send(msg)` (or a `gui.enum` variant), and returns the next `model`.

### Handling Object Messages (`switch (msg.type)`)

For real apps, plain `{ type: "...", ... }` message objects are the clearest pattern because they
carry payloads directly into `update(model, msg)`:

```js
"use strict";
const gui = require("gui-iup");
const { h } = gui;

const app = gui.app({
    init: () => ({ draft: "", items: [] }),

    update(model, msg) {
        switch (msg.type) {
            case "setDraft":
                return { ...model, draft: msg.value };
            case "add": {
                const text = model.draft.trim();
                if (!text) return model;
                return { ...model, draft: "", items: [...model.items, text] };
            }
            case "clear":
                return { ...model, items: [] };
            default:
                return model;
        }
    },

    view(model, ctx) {
        return h.dialog({ title: "Quick Notes", size: "340x240", margin: "12x12" }, [
            h.vbox({ gap: 8, expand: "yes" }, [
                h.hbox({ gap: 8, expand: "horizontal" }, [
                    h.text({
                        value: model.draft,
                        placeholder: "Add a note...",
                        expand: "horizontal",
                        // `ev.target` is the native GuiElement that fired the event:
                        onChange: (ev) => ctx.send({ type: "setDraft", value: ev.target.value || "" }),
                    }),
                    h.button("Add", {
                        active: model.draft.trim().length > 0,
                        onClick: () => ctx.send({ type: "add" }),
                    }),
                ]),
                model.items.length === 0
                    ? h.label("No notes yet.", { align: "center", expand: "horizontal" })
                    : h.list({ items: model.items, expand: "yes" }),
                h.button("Clear All", {
                    active: model.items.length > 0,
                    expand: "horizontal",
                    onClick: () => ctx.send({ type: "clear" }),
                }),
            ]),
        ]);
    },
});

app.done.then((code) => process.exit(code));
```

*(Tip: For fixed no-payload actions you can also use `const Msg = gui.enum("Msg", { Inc: 1, Dec: 2 })`,
pass `onClick: Msg.Inc`, and match `switch (msg)` in `update(model, msg)`. Both styles receive the
raw message directly in `update`.)*

### Conditional Children — Exact Rules (Avoid the `0 &&` Pitfall!)

When flattening child arrays, `@onde/gui-iup` skips **only**:
- `null`
- `undefined`
- booleans (`false` and `true`)

It does **not** skip `0` or `""`. Passing a number or empty string as a container child throws a
`TypeError` because a raw primitive is not a widget VNode.

```js
// GOOD — boolean expression evaluates to `false` (skipped) or a VNode:
model.items.length === 0 && h.label("Empty!")
model.items.length > 0 ? h.label(`${model.items.length} items`) : null

// BAD — when items.length is 0, evaluates to `0` (NOT skipped -> throws!):
model.items.length && h.label("Has items")
```

### Stable Keys for Dynamic Siblings

Unkeyed children are matched by position and kind. If a badge/chip/button can appear before a
row of controls, key every control so a button is not re-used or recreated while its native
callback is running:

```js
h.hbox({ expand: "horizontal" }, [
    active && h.surface("Active", { key: "badge" }),
    h.space({ key: "fill", expand: "horizontal", size: "1x1" }),
    h.button("Run", { key: "run", onClick: actions.run }),
    h.button("Debug", { key: "debug", onClick: actions.debug }),
]);
```

Keep handler identities stable as well: pass a controller method (`onClick: actions.run`) or cache
per-item handlers instead of creating a new arrow on every `view()` call.

### Reusable Function Components

Any plain function returning a VNode works with `h(Component, props)`:

```js
function StatusBadge({ label, active, onClick }) {
    return h.button(active ? `[${label}]` : label, { expand: "horizontal", onClick });
}

// Inside view():
h(StatusBadge, {
    label: "Active",
    active: model.filter === "active",
    onClick: () => ctx.send({ type: "filter", value: "active" }),
});
```

---

## 5. Reaching a Native Widget Directly with `ref`

Most widgets are driven purely through props (`value`, `title`, `checked`, `rows`). A few native
widgets—such as populating a `tree` after mount, anchoring a `popover` to a button, or manually
calling `canvas.redraw()`—need a reference to the underlying native `GuiElement`.

Pass a **`ref`** prop using either:
1. **A ref object** (`const myRef = { current: null }`): `@onde/gui-iup` sets `myRef.current = el`
   when the widget mounts and resets `myRef.current = null` when it unmounts.
2. **A callback function** (`ref: (el) => { ... }`): called with the `GuiElement` on mount and
   `null` on unmount.

A ref also gives you **`el.focus()`** (or `gui.focus(el)`). IUP processes focus only after the main
loop regains control, and ignores elements that are not mapped, active and visible. After adding a
tab/page, re-apply its `valuePos` once the child exists, then focus on a later turn:

```js
function focusSoon(el) {
    setTimeout(() => el?.focus(), 40);
    setTimeout(() => el?.focus(), 180);
}
```

```js
const anchorRef = { current: null };
let activePop = null;

// Inside view():
h.button("Show Info", {
    ref: anchorRef,
    onClick() {
        if (!anchorRef.current) return;
        if (activePop && !activePop.destroyed) {
            activePop.hide();
            activePop.destroy();
            activePop = null;
            return;
        }
        activePop = gui.popover(gui.vbox([gui.label("Anchored!")], { margin: "10x10" }), {
            anchor: anchorRef.current,
            placement: "bottom",
            autoHide: true,
        });
        activePop.show();
    },
});
// Destroy `activePop` in `onClose()` when the window exits.
```

---

## 6. Async Work (`fs.promises`, `setTimeout`, `fetch`)

Because `@onde/gui-iup` runs inside `onde:loop`, normal async JavaScript never blocks the UI thread.
When an async task finishes, feed its result into MVU with `app.send(...)`:

```js
const fs = require("fs");

fs.promises
    .readFile("notes.json", "utf8")
    .then((raw) => app.send({ type: "loaded", items: JSON.parse(raw) }))
    .catch(() => app.send({ type: "status", text: "Starting fresh" }));
```

Multiple synchronous `app.send(...)` calls in the same turn are batched in a single microtask
re-render.

### Offloading Heavy Work to a Worker

`await` only helps when the work actually yields. A parser, interpreter, solver, image pipeline or
any other CPU-bound loop still runs on the single GUI thread and freezes Cocoa. Move it to a
`worker_threads` Worker and keep the main thread to native calls and model updates:

- The Worker owns the heavy engine; it must never touch `GuiElement`s.
- Cross the boundary with structured-cloneable plain data only (strings, numbers, arrays, plain
  objects). Serialize `Map`/`Set`/cyclic debug values yourself.
- Give every run a `runId`; ignore messages from a terminated/stale worker.
- Make **Stop** a `worker.terminate()`; there is no cooperative cancel inside a busy CPU loop.
- Worker `fs` (callback or `fs.promises`) is available; synchronous `fs` is also acceptable there
  because it is off the UI thread.

```js
// engine.worker.js
const { parentPort, workerData } = require("worker_threads");
const { Engine } = require(workerData.enginePath);

let pendingInputs = new Map();
let nextInput = 0;
let controller = null; // your engine's DebuggerController, when debugging

const io = {
    output(text) {
        parentPort.postMessage({ type: "log", stream: "stdout", text });
    },
    error(text) {
        parentPort.postMessage({ type: "log", stream: "stderr", text });
    },
    input(prompt) {
        const id = ++nextInput;
        parentPort.postMessage({ type: "input-request", id, prompt });
        return new Promise((resolve) => pendingInputs.set(id, resolve));
    },
};

parentPort.on("message", (message) => {
    if (message.type === "input-response") {
        pendingInputs.get(message.id)?.(message.value);
        pendingInputs.delete(message.id);
        return;
    }
    if (message.type === "debug-command") {
        controller?.[message.command](); // continue / stepInto / stepOver
        return;
    }
    if (message.type === "run") {
        run(message);
    }
});

async function run({ runId, source, debug }) {
    try {
        const engine = new Engine(io, { debug });
        controller = engine.debugger ?? null;
        const result = await engine.execute(source);
        parentPort.postMessage({ type: "done", runId, result });
    } catch (error) {
        parentPort.postMessage({ type: "crash", runId, message: error.message });
    }
}
```

```js
// main thread — controller
const worker = new Worker(path.join(__dirname, "engine.worker.js"), {
    workerData: { enginePath: require.resolve("./engine.js") },
});

worker.on("message", (message) => {
    if (message.type === "log") appendLog(message);
    else if (message.type === "input-request") app.send({
        type: "input",
        requestId: message.id,
        prompt: message.prompt,
    });
    else if (message.type === "done") app.send({ type: "done", result: message.result });
    else if (message.type === "crash") app.send({ type: "crash", message: message.message });
});

worker.postMessage({ type: "run", runId: 1, source, debug: true });

function stop() {
    worker.terminate();
    app.send({ type: "stopped" });
}
```

A useful message protocol is `run`, `cancel`/terminate, `input-request` → `input-response`,
`debug`/`debug-command`, `log`, `done`, and `crash`. Start one Worker per run when runs are rare;
reuse a long-lived Worker for a REPL, but still terminate and recreate it after a crash or Stop.
Never create a Worker inside a per-keystroke or per-scroll handler.

If the engine pauses on a runtime error, the UI must eventually resume it (or terminate the
Worker), otherwise `execute()` never settles. Treat pause snapshots as ordinary messages and send
`continue` only when the user asks.

---

## 7. Dynamic Lists with `gui.factory` (`ctx.send` vs. `ctx.emit`)

Returning the full tree from `view(model)` works well for static layouts. For **dynamic lists of
interactive rows** (todos, chat feeds, search results), `gui.factory()` manages each row by key so
inserting, editing, or deleting one row only touches that single native widget subtree.

### Understanding the Two `ctx` Objects

`gui.app` and `gui.factory` each pass a `ctx` object to their `view()`, with distinct scopes:

| Context | Method | Where it goes |
| --- | --- | --- |
| **`gui.app`** `view(model, ctx)` | `ctx.send(msg)` | Calls the **app's** `update(model, msg)` |
| **`gui.app`** `view(model, ctx)` | `ctx.quit(code)` | Closes the app and resolves `app.done` |
| **`gui.factory`** `view(rowState, ctx)` | `ctx.send(rowMsg)` | Calls that **row's own local** `update(rowState, rowMsg)` (only re-renders that row) |
| **`gui.factory`** `view(rowState, ctx)` | `ctx.emit(event)` | Calls the factory's **`onOutput(event, meta)`** callback — bridge this to `app.send(event)` to notify the parent app |
| **`gui.factory`** `view(rowState, ctx)` | `ctx.remove()` | Removes that row from the factory container |

```js
// 1. Define the row blueprint once
const TodoRow = gui.factory({
    key: (task) => task.id,
    init: (task) => ({ ...task }),
    view(task, ctx) {
        return h.hbox({ gap: 8, expand: "horizontal" }, [
            h.toggle(task.done ? `✓ ${task.title}` : task.title, {
                checked: task.done,
                expand: "horizontal",
                // Notify the parent app via ctx.emit -> onOutput -> app.send:
                onChange: () => ctx.emit({ type: "toggle", id: task.id }),
            }),
            h.button("Delete", {
                size: "68x",
                onClick: () => ctx.emit({ type: "remove", id: task.id }),
            }),
        ]);
    },
});

// 2. Mount the factory and bridge row outputs to the MVU app
//    (`onOutput` runs asynchronously on user clicks, after `app` is initialized below)
const todoList = TodoRow.mount({
    container: "vbox",
    gap: 6,
    expand: "horizontal",
    onOutput: (event) => app.send(event),
});

// 3. Embed `todoList` inside your MVU view()
h.scroll(todoList, { expand: "yes" });

// 4. Sync initial items right after creating `app`, and again whenever tasks change in update():
todoList.sync(app.getModel().tasks);
```

---

## 8. Custom Styling with `surface` & Live OS Themes

When you need rounded pill buttons, gradient buttons, SVG icon buttons, toggle chips, or custom
cards that adapt automatically to macOS Light and Dark Mode, use `h.surface` / `gui.surface` with
`gui.theme`:

```js
gui.theme.addCss(`
    #deploy-btn {
        background: var(--sys-accent);
        color: var(--sys-accent-fg);
        border-radius: 8px;
        padding: 8px 16px;
        font-weight: bold;
        cursor: pointer;
    }
    #deploy-btn:hover { background: var(--sys-accent-hover); }
`);

h.surface("Deploy", {
    name: "deploy-btn",
    onClick: () => ctx.send({ type: "deploy" }),
});
```

See the dedicated [Canvas, Surface & CSS Reference](../reference/gui/surface.md) for the full list
of `--sys-*` system theme variables, supported vs. unsupported CSS features, SVG icons, reactive
`style` mutation, and raw 2D `canvas` drawing.

---

## 9. Permissions (`--permission`)

When running under `onde --permission`, `@onde/gui-iup` follows `onde`'s standard capability model:

| Operation | Required Permission |
| --- | --- |
| Loading `@onde/gui-iup` (`libonde_gui.dylib`) | `--allow-ffi` and `--allow-fs-read=<project-dir>` |
| Loading a CSS file with `gui.theme.addCssFile(path)` | `--allow-fs-read=<css-path>` (uses `node:fs.readFileSync`) |
| Saving app data (e.g., `todos.json`) | `--allow-fs-write=<data-dir>` |

See the [Permissions Guide](permissions.md) for policy files and CLI flags.

---

## 10. Where to Go Next

- **Per-Category Widget Reference (Declarative + Imperative + Pitfalls):**
  - [GUI Reference Home & Unified Event Table](../reference/gui/README.md)
  - [Basics & Inputs](../reference/gui/basics.md) · [Lists, Ranges & Dates](../reference/gui/lists.md) · [Table & Tree](../reference/gui/data.md) · [Colors](../reference/gui/colors.md) · [Layouts & Containers](../reference/gui/layouts.md) · [Menus, Dialogs & System](../reference/gui/system.md) · [Canvas, Surface & CSS](../reference/gui/surface.md)
- **Runnable Examples:**
  - [examples/gui-todo/](../../examples/gui-todo/README.md) — Complete MVU + `gui.factory` Todo app with `ondec bundle` `.app` packaging.
  - [examples/gui-gallery/](../../examples/gui-gallery/README.md) — Interactive 7-tab gallery showcasing all 50 widgets.
  - [examples/doc-reader/](../../examples/doc-reader/README.md) — Native Markdown documentation browser: tree navigation plus a LiteHTML reading surface.
