# Building Native Desktop GUIs in `onde`: A Beginner's Guide to MVU

Welcome! This guide walks you from zero to building real native desktop apps in JavaScript with
**`onde`** and **`@onde/gui-iup`**, using the **MVU (Model–View–Update)** architecture.

No build step, no JSX compiler, and no bundled web browser required—your app renders real native OS
widgets (Cocoa on macOS) in a ~1.5 MB plugin and sleeps at near-zero CPU when idle.

> **Looking for the full API reference?** See [docs/gui-plugin.md](gui-plugin.md) and the [Widget Reference](gui-widgets.md).
> **Want to jump straight into a real app?** Run [examples/gui-todo/](../examples/gui-todo/README.md).

---

## 1. Quick Setup (macOS)

From the `onde` repository root, build & pack `@onde/gui-iup`, then install it into your app folder
with `tuckbox plugin`:

```sh
# 1. Build libonde_gui.dylib and pack the .tar.zst plugin archive
./packages/gui-iup/scripts/pack.sh --build

# 2. Create a new project folder and install the plugin
mkdir my-app && cd my-app
printf '{"name":"my-app","version":"1.0.0"}\n' > package.json
/path/to/onde /path/to/tuckbox/bin/tuckbox.js plugin add \
  /path/to/dist/plugins/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst
```

Now any script inside `my-app/` can import the plugin with:

```js
const gui = require("gui-iup"); // or require("@onde/gui-iup") / require("onde:plugin/@onde/gui-iup")
```

---

## 2. Your First Window

Create `hello.js`:

```js
"use strict";
const gui = require("onde:plugin/@onde/gui-iup");
const { h } = gui;

const app = gui.app({
    init: () => ({ name: "world" }),
    view(model) {
        return h.dialog({ title: "Hello", size: "260x110", margin: "12x12" }, [
            h.vbox({ gap: 8 }, [
                h.label(`Hello, ${model.name}!`, { align: "center", expand: "horizontal" }),
                h.button("Quit", { expand: "horizontal", onClick: () => app.quit(0) }),
            ]),
        ]);
    },
});

app.done.then((code) => process.exit(code));
```

Run it:

```sh
/path/to/onde hello.js
```

Notice two things right away:
- You did not manually call `show()` or start a `setInterval` pump—`gui.app()` displays the dialog
  and hooks AppKit's run loop directly into `onde`'s event loop via `onde:loop`.
- Layout options are short, validated lowercase strings (`align: "center"`,
  `expand: "horizontal"`). If you mistype `"horizontl"`, `@onde/gui-iup` throws a `TypeError`
  immediately instead of silently ignoring it.

---

## 3. What Is MVU (Model–View–Update)?

When beginners build their first GUI app imperatively, it usually starts simple (`label.title = ...`)
and quickly turns into a web of widgets mutating each other:

> *"Clicking Delete has to remove the row, update the counter label, recalculate the progress bar,
> disable the Clear button if nothing is completed, and save to disk—oops, I forgot the progress bar!"*

**MVU** (popularized by Elm and Relm4) eliminates that whole class of bugs with **one simple rule**:
data flows in **one direction** around a circle.

```text
         ┌────────────────────────────────────────┐
         │                                        │
         ▼                                        │
    ┌─────────┐    view(model, ctx)    ┌─────────────────────┐
    │  Model  │ ─────────────────────► │   Declarative UI    │
    │ (state) │                        │   (native widgets)  │
    └─────────┘                        └──────────┬──────────┘
         ▲                                        │
         │                                        │ user clicks / types
         │   new Model                            │ or async I/O finishes
         │                                        ▼
    ┌───────────────────────┐   Msg / event  ┌──────────┐
    │  update(model, msg)   │ ◄───────────── │ ctx.send │
    └───────────────────────┘                └──────────┘
```

There are only **three** pieces to understand:

1. **Model** — A plain JavaScript object holding *all* of your app's state (`{ count: 0 }`).
   - It is the **single source of truth**.
   - Never mutate `model` directly (`model.count++`); instead return a new object
     (`{ ...model, count: model.count + 1 }`).
2. **View** — A pure function `view(model, ctx)` that describes *what the UI should look like right
   now* using `h.*` helpers.
   - You don't tell the UI *"change label X and disable button Y"*. You simply return the tree for
     the current `model`, and `@onde/gui-iup` diffs it against the previous tree and updates **only**
     the attributes that actually changed.
3. **Update** — A function `update(model, msg)` that takes the current `model` plus a message
   (`msg`) describing *what happened*, and returns the next `model`.

---

## 4. Step-by-Step: Building a Counter in MVU

Let's put all three pieces together:

```js
"use strict";
const gui = require("onde:plugin/@onde/gui-iup");
const { h } = gui;

// Messages: every event that can change our state.
const Msg = gui.enum("Msg", {
    Inc: 1,
    Dec: 2,
    Reset: 3,
});

const app = gui.app({
    // 1. Initial Model
    init: () => ({ count: 0 }),

    // 2. Update: (model, msg) -> next model
    update(model, msg) {
        switch (msg) {
            case Msg.Inc:
                return { ...model, count: model.count + 1 };
            case Msg.Dec:
                return { ...model, count: model.count - 1 };
            case Msg.Reset:
                return { ...model, count: 0 };
            default:
                return model;
        }
    },

    // 3. View: model -> VNode tree
    view(model) {
        return h.dialog(
            { title: "Counter", size: "240x150", margin: "12x12", resizable: false },
            [
                h.vbox({ gap: 8 }, [
                    h.label(String(model.count), {
                        font: "Helvetica, 32",
                        align: "center",
                        expand: "horizontal",
                    }),
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.button("−", { size: "x36", expand: "horizontal", onClick: Msg.Dec }),
                        h.button("+", { size: "x36", expand: "horizontal", onClick: Msg.Inc }),
                    ]),
                    h.button("Reset", {
                        size: "x36",
                        active: model.count !== 0, // automatically disabled at 0!
                        expand: "horizontal",
                        onClick: Msg.Reset,
                    }),
                ]),
            ],
        );
    },
});

app.done.then((code) => process.exit(code));
```

Look at `active: model.count !== 0` on the Reset button:
- When `count` is `0`, Reset is disabled.
- Click `+`, `count` becomes `1`, and Reset enables itself automatically.
- Click `Reset`, `count` returns to `0`, and Reset disables itself again.
- You never had to remember to toggle `resetButton.active` in three different click handlers!

### Messages with Payloads (`ctx.send`)

`gui.enum(...)` is great for fixed button actions, and when an event carries data (like typed text
or a task ID), call `ctx.send({ type: "...", ... })`:

```js
h.text({
    value: model.draft,
    placeholder: "Type your name...",
    expand: "horizontal",
    onChange: (ev) => ctx.send({ type: "setDraft", value: ev.target.value || "" }),
})
```

### Reusable Function Components

Any plain function that returns a VNode can be passed to `h(Component, props)`:

```js
function FilterButton({ label, active, onClick }) {
    return h.button(active ? `[${label}]` : label, {
        expand: "horizontal",
        onClick,
    });
}

// Use it anywhere inside view():
h(FilterButton, {
    label: "Active",
    active: model.filter === "active",
    onClick: () => ctx.send({ type: "filter", filter: "active" }),
})
```

Conditional elements work just like React—falsy values (`false`, `null`, `undefined`) are skipped:

```js
model.tasks.length === 0 && h.label("Nothing to do!", { align: "center", expand: "horizontal" })
```

---

## 5. Async Work in MVU (`setTimeout`, `fs.promises`, `fetch`)

Because `@onde/gui-iup` integrates natively with `onde:loop`, normal JavaScript async operations run
concurrently without freezing the window. When an async operation finishes, simply feed its result
back into MVU with `app.send(...)`:

```js
fs.promises
    .readFile("todos.json", "utf8")
    .then((raw) => app.send({ type: "loaded", tasks: JSON.parse(raw) }))
    .catch(() => app.send({ type: "status", text: "Starting fresh" }));
```

If you call `app.send(...)` multiple times in the same synchronous turn, `gui.app()` batches them in
a microtask and re-renders `view()` once.

---

## 6. Layouts & Widgets Cheat Sheet

Native GUI layouts are built by nesting boxes:

| Widget | Purpose | Key Props |
| --- | --- | --- |
| `h.dialog(props, children)` | Top-level window | `title`, `size` (`"380x300"`), `minSize`, `maxSize`, `resizable`, `shrink`, `menu`, `onClose` |
| `h.vbox(props, children)` | Vertical stack | `gap`, `margin`, `expand`, `align` |
| `h.hbox(props, children)` | Horizontal row | `gap`, `margin`, `expand`, `align` |
| `h.grid(props, children)` | Multi-column grid | `columns`, `gapcol`, `gaplin`, `margin` |
| `h.scroll(child, props)` | Scrollable viewport | `expand: "yes"` |
| `h.tabs(props, children)` | Tabbed pages | Set `tabTitle: "General"` on each child |
| `h.frame(props, child)` | Titled border box | `title`, `margin` |
| `h.split(props, c1, c2)` | Draggable split pane | `orientation` (`"horizontal"` / `"vertical"`), `value` |
| `h.label(text, props)` | Static text | `font`, `align`, `expand` |
| `h.button(text, props)` | Push button | `size`, `active`, `expand`, `onClick` |
| `h.text(props)` | Single/multi-line input | `value`, `placeholder`, `multiline`, `readonly`, `password`, `onChange` |
| `h.toggle(title, props)` | Checkbox | `checked`, `onChange` |
| `h.list(props)` | Listbox or dropdown | `items` (`string[]`), `dropdown`, `value`, `onChange`, `onSelect` |
| `h.progress(props)` | Progress bar | `min`, `max`, `value`, `marquee` |
| `h.slider(props)` | Range slider | `min`, `max`, `step`, `value`, `orientation`, `onChange` |
| `h.menu` / `h.submenu` / `h.item` | Native menu bar | Attach via `menu` prop on `h.dialog` |

### Two layout rules that save hours

1. **`expand` controls stretching:**
   - `"no"` — keep natural size (default for buttons).
   - `"horizontal"` — stretch across the full width (what you usually want for inputs, labels,
     progress bars, and horizontal rows).
   - `"yes"` — stretch both horizontally and vertically (what you want for a `h.scroll(...)` list or
     main content area).
2. **`size` uses `"WxH"`:** `"380x300"` sets width and height; `"56x"` sets width only; `"x36"` sets
   height only.

---

## 7. Dynamic Lists with the Factory Pattern (`gui.factory`)

For a fixed dialog layout, returning the whole tree from `view(model)` is fast and effortless.
For a **dynamic list of interactive rows** (todos, chat messages, search results, open tabs),
`gui.factory()` gives you **keyed, surgical native updates**:

- Each row is created once and patched in place when its data changes.
- Adding, deleting, filtering, or reordering rows inserts/detaches only the affected native
  widgets—sibling rows are untouched.
- Rows communicate back to your MVU `app` via `ctx.emit(event)` (or manage private row-local state
  via `ctx.send(itemMsg)`).

Here is the exact pattern used in [examples/gui-todo/app.js](../examples/gui-todo/app.js):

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
                onChange: () => ctx.emit({ type: "toggle", id: task.id }),
            }),
            h.button("Delete", {
                size: "52x",
                onClick: () => ctx.emit({ type: "remove", id: task.id }),
            }),
        ]);
    },
});

// 2. Mount a live factory container and forward row events into MVU
const todoList = TodoRow.mount({
    container: "vbox",
    gap: 6,
    expand: "horizontal",
    onOutput: (event) => app.send(event),
});

// 3. Embed `todoList` directly inside your MVU view()
h.scroll(todoList, { expand: "yes" })

// 4. Whenever tasks or filter change in update(), sync the visible rows:
todoList.sync(visibleTasks(next.tasks, next.filter));
```

For standalone imperative list manipulation, a mounted factory also supports `push()`, `unshift()`,
`insert()`, `removeAt()`, `removeByKey()`, `updateByKey()`, `move()`, `clear()`, and `onChange()`.

---

## 8. Try the Full Todo App Demo

The complete runnable app in [examples/gui-todo/app.js](../examples/gui-todo/app.js) combines
everything in this guide:

- MVU (`gui.app`) managing tasks, draft input, active filter, status text, and progress bar
- `TodoRow` (`gui.factory`) syncing the visible task rows inside `h.scroll(todoList)`
- Reusable `FilterButton` function component
- Native File menu (`Add Sample Tasks`, `Clear Completed`, `Quit`)
- Debounced async persistence to `todos.json` via `fs.promises`

Run it from the repository root:

```sh
./packages/gui-iup/scripts/pack.sh --build
(
  cd examples/gui-todo
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-*.tar.zst
)
./target/release/onde examples/gui-todo/app.js
```

---

## 9. When to Use Declarative MVU vs. Imperative

| Situation | Best Tool |
| --- | --- |
| Full app window with interdependent state (forms, dashboards, editors) | **`gui.app` (MVU) + `h`** |
| Dynamic lists, rows, feeds, or tabs | **`gui.factory`** embedded in MVU or imperative containers |
| Custom state manager or manual render trigger | **`gui.mount(vnode)`** (`mounted.update(nextVNode)`) |
| Tiny 20-line utility script or one-off modal (`fileDialog` / `messageDialog`) | **Imperative widgets** (`gui.dialog`, `gui.fileDialog`, `el.title = ...`) |

All four share the exact same native C shim and `onde:loop` integration, so you can mix them freely.

---

## 10. Common Pitfalls & Tips

- **Don't mutate `model` in place:** `gui.app()` compares `Object.is(next, model)` to decide whether
  to re-render. Always return a new object (`{ ...model, count: model.count + 1 }`).
- **Unknown properties fail loudly:** Writing `btn.expnd = "horizontal"` throws `TypeError`. If you
  genuinely need an uncommon raw IUP attribute, use `el.set("RAW_ATTR", "val")` / `el.get("RAW_ATTR")`.
- **Preventing window close:** Return `false` from `onClose` (in `gui.app` or `h.dialog`) to keep
  the window open—for example, when prompting *"Save unsaved changes?"*.
- **Running with `--permission`:** Loading `@onde/gui-iup` requires `--allow-ffi` and
  `--allow-fs-read=<your-project>` (plus `--allow-fs-write=<store>` if your app writes files).
