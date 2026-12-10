# Building Native Desktop GUIs in `onde`: Complete Beginner & Widget Guide

Welcome! This guide walks you from zero to building real native desktop apps in JavaScript with
**`onde`** and **`@onde/gui-iup`**, covering **MVU (Model–View–Update)**, **`gui.factory`**,
**CSS-styled `surface` & `canvas`**, and **declarative (`h.*`) + imperative (`gui.*`) usage for all
50 widgets**.

No build step, no JSX compiler, and no bundled web browser required—your app renders real native OS
widgets (Cocoa on macOS) in a ~1.5 MB plugin and sleeps at near-zero CPU when idle.

> **Looking for the detailed attribute & enum tables?** See [docs/gui-widgets.md](gui-widgets.md),
> [docs/gui-plugin.md](gui-plugin.md), and the [Canvas & Surface Spec](gui-surface-spec.md).
> **Want to run real apps right away?** Try [examples/gui-todo/](../examples/gui-todo/README.md) and
> the 7-tab [examples/gui-gallery/](../examples/gui-gallery/README.md).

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

Now any script inside `my-app/` can import the plugin directly by bare name:

```js
const gui = require("gui-iup"); // or require("@onde/gui-iup") / require("onde:plugin/@onde/gui-iup")
```

---

## 2. Your First Window (Declarative vs. Imperative)

`@onde/gui-iup` supports both **declarative MVU** (`gui.app` + `h.*`) and **imperative** (`gui.*`
constructors + property assignments) programming styles on the exact same native backend.

### Declarative (`gui.app` + `h.*`)

```js
"use strict";
const gui = require("gui-iup");
const { h } = gui;

const app = gui.app({
    init: () => ({ name: "world" }),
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

### Imperative (`gui.*` + `gui.run`)

```js
"use strict";
const gui = require("gui-iup");

const label = gui.label("Hello, world!", { align: "center", expand: "horizontal" });
const quitBtn = gui.button("Quit", { expand: "horizontal", onClick: () => gui.quit(0) });
const dlg = gui.dialog({
    title: "Hello",
    size: "260x110",
    margin: "12x12",
    children: [gui.vbox([label, quitBtn], { gap: 8 })],
});

dlg.show();
gui.run().then((code) => process.exit(code));
```

Run either script with:

```sh
/path/to/onde hello.js
```

Notice two helpful defaults right away:
- You never write a `setInterval` pump—`gui.app()` / `gui.run()` integrates AppKit's run loop into
  `onde:loop` natively.
- Layout options are validated lowercase strings (`align: "center"`, `expand: "horizontal"`). Typos
  like `"horizontl"` throw a `TypeError` immediately instead of failing silently.

---

## 3. What Is MVU (Model–View–Update)?

When beginners build their first GUI app imperatively, it starts simple (`label.title = ...`) and
quickly turns into a web of widgets mutating each other:

> *"Clicking Delete has to remove the row, update the counter label, recalculate the progress bar,
> disable the Clear button if nothing is completed, and save to disk—oops, I forgot the progress bar!"*

**MVU** (popularized by Elm and Relm4) eliminates that whole class of bugs with **one rule**: data
flows in **one direction** around a circle.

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

There are only **three** pieces:
1. **Model** — A plain JS object holding *all* of your app's state (`{ count: 0 }`). Never mutate it
   in place; return a new object (`{ ...model, count: model.count + 1 }`).
2. **View** — A pure function `view(model, ctx)` returning a VNode tree with `h.*`. `@onde/gui-iup`
   diffs it against the previous tree and updates **only** the native attributes that changed.
3. **Update** — `update(model, msg)` takes the current `model` and a message (`msg`) describing what
   happened, and returns the next `model`.

---

## 4. Step-by-Step: Building a Counter in MVU

```js
"use strict";
const gui = require("gui-iup");
const { h } = gui;

const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Reset: 3 });

const app = gui.app({
    init: () => ({ count: 0 }),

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

### Messages with Payloads (`ctx.send`), Function Components & Conditionals

When an event carries data, call `ctx.send({ type: "...", ... })`:

```js
h.text({
    value: model.draft,
    placeholder: "Type your name...",
    expand: "horizontal",
    onChange: (ev) => ctx.send({ type: "setDraft", value: ev.target.value || "" }),
})
```

Any plain function returning a VNode works as a reusable component (`h(Component, props)`), and
falsy children (`false`, `null`, `undefined`) are skipped automatically:

```js
function FilterButton({ label, active, onClick }) {
    return h.button(active ? `[${label}]` : label, { expand: "horizontal", onClick });
}

// Inside view():
h(FilterButton, { label: "Active", active: model.filter === "active", onClick: () => ... })
model.tasks.length === 0 && h.label("Nothing to do!", { align: "center", expand: "horizontal" })
```

---

## 5. Async Work in MVU (`setTimeout`, `fs.promises`, `fetch`)

Because `@onde/gui-iup` integrates with `onde:loop`, normal async JS runs concurrently without
freezing the window. Feed completions back into MVU with `app.send(...)`:

```js
fs.promises
    .readFile("todos.json", "utf8")
    .then((raw) => app.send({ type: "loaded", tasks: JSON.parse(raw) }))
    .catch(() => app.send({ type: "status", text: "Starting fresh" }));
```

Multiple synchronous `app.send(...)` calls in the same turn are coalesced into a single microtask
re-render.

---

## 6. Styling Custom Controls with `surface`, CSS & Live Themes

When stock OS buttons aren't enough—rounded pills, gradient buttons, icon buttons, toggle chips,
cards, switches, or sparklines—use **`surface`** together with **`gui.theme`** and the `Onde-CSS-1`
CSS subset:

- **Live OS CSS variables (`--sys-*`):** `--sys-bg`, `--sys-fg`, `--sys-surface`, `--sys-surface-fg`,
  `--sys-accent`, `--sys-accent-fg`, `--sys-accent-hover`, `--sys-accent-active`, `--sys-danger`,
  `--sys-border`, `--sys-border-strong`, `--sys-hover-bg`, `--sys-active-bg`, `--sys-focus-ring`,
  `--sys-muted-fg`, `--sys-font-family`, `--sys-font-size`, `--sys-radius`. All update automatically
  when the OS toggles Dark Mode or when you set `gui.theme.appearance = "dark" | "light" | "system"`.
- **GTK-style CSS resources:** Register a CSS string (`gui.theme.addCss(...)`) or file
  (`gui.theme.addCssFile("./app.css")`) with `:root`, `@media (prefers-color-scheme: dark|light)`,
  `#name`, `.class`, `:hover`, `:active`, `:checked`, `:focus`, and `:disabled`, then set `name` /
  `className` on any `surface`.
- **Reactive CSS-in-JS `Proxy`:** Mutating `btn.style.background = "#10b981"` or
  `btn.style[":hover"].background = "#059669"` (or a shared `gui.reactiveStyle({ ... })`) repaints
  automatically in a single coalesced microtask.
- **True transparency:** Rounded corners and alpha fills composite cleanly over `IupFrame` cards,
  `IupTabs` panes, and dialogs.

```js
gui.theme.addCss(`
    #deploy-btn {
        background: linear-gradient(180deg, var(--sys-accent), var(--sys-accent-hover));
        color: var(--sys-accent-fg);
        border-radius: 8px;
        padding: 8px 16px;
        font-weight: bold;
        cursor: pointer;
    }
    #deploy-btn:hover { background: var(--sys-accent-hover); }
`);

// Declarative:
h.surface("Deploy", {
    name: "deploy-btn",
    icon: "M12 2L4 20l8-4 8 4z", // 24x24 SVG path
    onClick: () => ctx.send({ type: "deploy" }),
});
```

---

## 7. Dynamic Lists with the Factory Pattern (`gui.factory`)

For dynamic lists of interactive rows (todos, chat messages, search results), `gui.factory()` gives
you keyed, surgical native updates—siblings are never rebuilt when one row changes:

```js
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

const todoList = TodoRow.mount({
    container: "vbox",
    gap: 6,
    expand: "horizontal",
    onOutput: (event) => app.send(event),
});

// Embed inside MVU view():
h.scroll(todoList, { expand: "yes" });

// Sync whenever tasks or filter change:
todoList.sync(visibleTasks(next.tasks, next.filter));
```

Mounted factories also expose imperative methods: `push()`, `unshift()`, `insert()`, `removeAt()`,
`removeByKey()`, `updateByKey()`, `move()`, `clear()`, and `onChange()`.

---

## 8. Complete Widget Cookbook (All 50 Widgets — Declarative & Imperative)

### Two Layout Rules That Save Hours

1. **`expand` controls stretching:** `"no"` keeps natural size (default on buttons), `"horizontal"`
   stretches across the full row width, `"vertical"` stretches vertically, and `"yes"` fills both
   axes (ideal for `scroll`, `tabs`, `table`, `tree`, `canvas`, and multi-line `text`).
2. **`size` uses `"WxH"`:** `"380x300"` sets both, `"120x"` sets width only, `"x36"` sets height
   only. Dialogs automatically compute a safe `minSize` from their contents unless `shrink: true`.

---

### 8.1 Containers & Layout (19 Widgets)

#### 1. `dialog` — Top-level native window
```js
// Declarative
h.dialog(
    { title: "My App", size: "520x360", minSize: "400x280", margin: "12x12", menu: menuBar, onClose: () => true },
    [h.label("Content")],
);

// Imperative
const dlg = gui.dialog({
    title: "My App",
    size: "520x360",
    minSize: "400x280",
    margin: "12x12",
    children: [gui.label("Content")],
    onClose: () => true,
});
dlg.show();
```

#### 2. `vbox` — Vertical stack container
```js
// Declarative
h.vbox({ gap: 8, margin: "10x10", expand: "yes" }, [h.label("Top"), h.label("Bottom")]);

// Imperative
const col = gui.vbox([gui.label("Top"), gui.label("Bottom")], { gap: 8, margin: "10x10", expand: "yes" });
```

#### 3. `hbox` — Horizontal row container
```js
// Declarative
h.hbox({ gap: 8, expand: "horizontal" }, [h.button("Cancel"), h.fill(), h.button("OK")]);

// Imperative
const row = gui.hbox([gui.button("Cancel"), gui.fill(), gui.button("OK")], { gap: 8, expand: "horizontal" });
```

#### 4. `grid` — Multi-column grid layout
```js
// Declarative
h.grid({ columns: 2, gapcol: 10, gaplin: 8, expand: "horizontal" }, [
    h.label("Host:"), h.text({ value: "localhost", expand: "horizontal" }),
    h.label("Port:"), h.text({ value: "8080", expand: "horizontal" }),
]);

// Imperative
const form = gui.grid(
    [gui.label("Host:"), gui.text({ value: "localhost", expand: "horizontal" })],
    { columns: 2, gapcol: 10, gaplin: 8, expand: "horizontal" },
);
```

#### 5. `zbox` — Stacked card deck (shows one child at a time)
```js
// Declarative
h.zbox({ valuePos: model.step, expand: "horizontal" }, [
    h.label("Step 1"),
    h.label("Step 2"),
    h.label("Step 3"),
]);

// Imperative
const deck = gui.zbox([gui.label("Step 1"), gui.label("Step 2")], { valuePos: 0, expand: "horizontal" });
deck.valuePos = 1; // switch to Step 2
```

#### 6. `multiBox` — Auto-wrapping flow layout
```js
// Declarative
h.multiBox({ orientation: "horizontal", gapHoriz: 6, gapVert: 6, expand: "yes" }, [
    h.button("Tag A"), h.button("Tag B"), h.button("Tag C"),
]);

// Imperative
const flow = gui.multiBox([gui.button("Tag A"), gui.button("Tag B")], {
    orientation: "horizontal", gapHoriz: 6, gapVert: 6, expand: "yes",
});
```

#### 7. `cbox` — Absolute coordinate canvas container (`cx`, `cy`)
```js
// Declarative
h.cbox({ size: "240x80" }, [
    h.label("Origin", { cx: 8, cy: 8 }),
    h.button("Placed", { cx: 110, cy: 36 }),
]);

// Imperative
const abs = gui.cbox([
    gui.label("Origin", { cx: 8, cy: 8 }),
    gui.button("Placed", { cx: 110, cy: 36 }),
], { size: "240x80" });
```

#### 8. `radio` — Mutually exclusive radio group for `toggle` children
```js
// Declarative
h.radio(
    h.hbox({ gap: 10 }, [
        h.toggle("Small", { checked: model.sz === "S", onChange: (ev) => ev.target.checked && ctx.send({ type: "sz", v: "S" }) }),
        h.toggle("Large", { checked: model.sz === "L", onChange: (ev) => ev.target.checked && ctx.send({ type: "sz", v: "L" }) }),
    ]),
);

// Imperative
const small = gui.toggle("Small", { checked: true });
const large = gui.toggle("Large");
const group = gui.radio(gui.hbox([small, large], { gap: 10 }));
```

#### 9. `frame` — Titled border group box
```js
// Declarative
h.frame({ title: "Account", margin: "10x10", expand: "horizontal" }, h.label("Signed in"));

// Imperative
const box = gui.frame(gui.label("Signed in"), { title: "Account", margin: "10x10", expand: "horizontal" });
```

#### 10. `scroll` — Scrollable viewport around a single child
```js
// Declarative
h.scroll({ expand: "yes" }, h.vbox({ gap: 6 }, rows));

// Imperative
const scroller = gui.scroll(gui.vbox(rows, { gap: 6 }), { expand: "yes" });
```

#### 11. `expander` — Collapsible disclosure panel
```js
// Declarative
h.expander(
    { title: "Advanced", state: model.open ? "open" : "close", barPosition: "top", onOpenClose: (ev) => ctx.send({ type: "exp", open: ev.open }) },
    h.label("Extra settings here"),
);

// Imperative
const exp = gui.expander(gui.label("Extra settings here"), {
    title: "Advanced", state: "open", barPosition: "top",
    onOpenClose: (ev) => console.log("open:", ev.open),
});
```

#### 12. `sbox` — Single-edge user-resizable container
```js
// Declarative
h.sbox({ direction: "east", showGrip: true }, h.frame({ title: "Sidebar" }, h.label("Drag edge")));

// Imperative
const sidebar = gui.sbox(gui.frame(gui.label("Drag edge"), { title: "Sidebar" }), {
    direction: "east", showGrip: true,
});
```

#### 13. `backgroundBox` — Solid-background container with optional border
```js
// Declarative
h.backgroundBox({ bgColor: "219 234 254", border: true }, h.label("Banner", { fgColor: "30 58 138" }));

// Imperative
const banner = gui.backgroundBox(gui.label("Banner", { fgColor: "30 58 138" }), {
    bgColor: "219 234 254", border: true,
});
```

#### 14. `detachBox` — Tear-off container that undocks into a floating window
```js
// Declarative
h.detachBox(
    { orientation: "vertical", showGrip: true, restoreWhenClosed: true, onDetached: (ev) => ctx.send({ type: "status", text: `Undocked (${ev.x},${ev.y})` }) },
    h.hbox({ gap: 8 }, [h.button("Cut"), h.button("Copy")]),
);

// Imperative
const toolbar = gui.detachBox(gui.hbox([gui.button("Cut"), gui.button("Copy")], { gap: 8 }), {
    orientation: "vertical", showGrip: true, restoreWhenClosed: true,
});
```

#### 15. `popover` — Anchored floating native popover (`NSPopover` on macOS)
```js
// Declarative (anchor via ref + show/hide)
h.popover({ ref: popRef, anchor: btnRef.current, placement: "bottom", arrow: true, autoHide: true }, h.label("Quick info"));

// Imperative (most common pattern)
const pop = gui.popover(gui.vbox([gui.label("Quick info")], { margin: "10x10" }), {
    anchor: anchorButton, placement: "bottom", arrow: true, autoHide: true,
});
pop.show(); // pop.hide(); pop.destroy();
```

#### 16. `tabs` — Native tabbed container (set `tabTitle` on each child)
```js
// Declarative
h.tabs({ expand: "yes", onTabChange: (ev) => ctx.send({ type: "tab", index: ev.index }) }, [
    h.vbox({ tabTitle: "General" }, [h.label("General settings")]),
    h.vbox({ tabTitle: "Network" }, [h.label("Network settings")]),
]);

// Imperative
const tabs = gui.tabs([
    gui.vbox([gui.label("General settings")], { tabTitle: "General" }),
    gui.vbox([gui.label("Network settings")], { tabTitle: "Network" }),
], { expand: "yes" });
```

#### 17. `split` — Two-pane resizable split view
```js
// Declarative
h.split({ orientation: "vertical", value: 300, expand: "yes" }, h.label("Left"), h.label("Right"));

// Imperative
const pane = gui.split(gui.label("Left"), gui.label("Right"), { orientation: "vertical", value: 300, expand: "yes" });
```

#### 18. `fill` — Flexible empty spacer (pushes siblings apart)
```js
// Declarative
h.hbox({ expand: "horizontal" }, [h.label("Left"), h.fill(), h.button("Right")]);

// Imperative
const row = gui.hbox([gui.label("Left"), gui.fill(), gui.button("Right")], { expand: "horizontal" });
```

#### 19. `space` — Fixed-size empty gap (`size: "WxH"`)
```js
// Declarative
h.hbox([h.button("A"), h.space({ size: "16x1" }), h.button("B")]);

// Imperative
const row = gui.hbox([gui.button("A"), gui.space({ size: "16x1" }), gui.button("B")]);
```

---

### 8.2 Controls (16 Widgets)

#### 20. `label` — Static or dynamic text display
```js
// Declarative
h.label(`Items: ${model.count}`, { font: "Helvetica, Bold 14", align: "center", expand: "horizontal" });

// Imperative
const lbl = gui.label("Items: 0", { font: "Helvetica, Bold 14", align: "center", expand: "horizontal" });
lbl.title = "Items: 5";
```

#### 21. `button` — Native push button
```js
// Declarative
h.button("Save", { size: "100x30", active: model.dirty, tip: "Save changes", onClick: () => ctx.send({ type: "save" }) });

// Imperative
const btn = gui.button("Save", { size: "100x30", onClick: () => console.log("saved") });
btn.active = false;
```

#### 22. `text` — Single-line, password, read-only, or multi-line text input
```js
// Declarative
h.text({ value: model.name, placeholder: "Enter name", expand: "horizontal", onChange: (ev) => ctx.send({ type: "name", v: ev.target.value }) });
h.text({ value: model.secret, password: true, expand: "horizontal" });
h.text({ value: model.notes, multiline: true, expand: "yes", size: "x100" });

// Imperative
const input = gui.text({ placeholder: "Enter name", expand: "horizontal", onChange: (ev) => console.log(ev.target.value) });
input.value = "Alice";
```

#### 23. `toggle` — Checkbox (or radio option inside `radio`)
```js
// Declarative
h.toggle("Enable notifications", { checked: model.notify, onChange: (ev) => ctx.send({ type: "notify", checked: ev.target.checked }) });

// Imperative
const cb = gui.toggle("Enable notifications", { checked: true, onChange: (ev) => console.log(ev.target.checked) });
cb.checked = false;
```

#### 24. `list` — Scrollable listbox or dropdown combobox
```js
// Declarative
h.list({ dropdown: true, items: ["Light", "Dark", "System"], value: model.themeIdx, onChange: (ev) => ctx.send({ type: "theme", v: ev.target.value }) });
h.list({ items: ["One", "Two", "Three"], value: model.rowIdx, expand: "yes", onDblClick: (ev) => ctx.send({ type: "open", index: ev.index }) });

// Imperative
const dd = gui.list({ dropdown: true, items: ["Light", "Dark"], value: "1", onChange: (ev) => console.log(ev.target.value) });
dd.items = ["Light", "Dark", "High Contrast"];
```

#### 25. `progress` — Determinate or indeterminate (marquee) progress bar
```js
// Declarative
h.progress({ min: 0, max: 100, value: model.pct, marquee: model.loading, expand: "horizontal" });

// Imperative
const bar = gui.progress({ min: 0, max: 100, value: 40, expand: "horizontal" });
bar.value = 75;
bar.marquee = true;
```

#### 26. `slider` — Horizontal or vertical range slider (`IupVal`)
```js
// Declarative
h.slider({ min: 0, max: 100, value: model.vol, expand: "horizontal", onChange: (ev) => ctx.send({ type: "vol", v: Number(ev.target.value) }) });

// Imperative
const vol = gui.slider({ orientation: "vertical", min: 0, max: 100, value: 50, size: "x80", onChange: (ev) => console.log(ev.target.value) });
```

#### 27. `separator` — Thin horizontal/vertical visual divider line
```js
// Declarative
h.vbox({ gap: 8 }, [h.label("Section 1"), h.separator(), h.label("Section 2")]);

// Imperative
const box = gui.vbox([gui.label("Section 1"), gui.separator(), gui.label("Section 2")], { gap: 8 });
```

#### 28. `link` — Clickable native hyperlink
```js
// Declarative
h.link("https://github.com/gen2brain/iup-go", "IUP Docs ↗", { onClick: () => ctx.send({ type: "status", text: "Opened link" }) });

// Imperative
const link = gui.link("https://github.com/gen2brain/iup-go", "IUP Docs ↗");
```

#### 29. `datePick` — Native date picker field (`"YYYY/MM/DD"`)
```js
// Declarative
h.datePick({ value: model.date, onChange: (ev) => ctx.send({ type: "date", v: ev.target.value }) });

// Imperative
const dp = gui.datePick({ value: "2026/12/09", onChange: (ev) => console.log(ev.target.value) });
```

#### 30. `calendar` — Embedded monthly calendar view
```js
// Declarative
h.calendar({ value: model.calDate, weekNumbers: true, onChange: (ev) => ctx.send({ type: "cal", v: ev.target.value }) });

// Imperative
const cal = gui.calendar({ value: "2026/12/09", onChange: (ev) => console.log(ev.target.value) });
```

#### 31. `tree` — Hierarchical native tree view (populated after `map()` via `setId`)
```js
// Declarative (use ref to populate branches/leaves after mount)
h.tree({ ref: treeRef, addExpanded: true, expand: "yes", onSelect: (ev) => ev.selected && console.log(ev.target.getId("TITLE", ev.nodeId)) });

// Imperative (insert branches/leaves in reverse order using LASTADDNODE)
const tr = gui.tree({ addExpanded: true, expand: "yes" });
// After dialog.map() / dialog.show():
tr.setId("TITLE", 0, "Workspace");
tr.setId("ADDBRANCH", 0, "src");
const branchId = Number(tr.get("LASTADDNODE"));
tr.setId("ADDLEAF", branchId, "main.js");
```

#### 32. `table` — Native multi-column data grid (`IupTable`)
```js
// Declarative
h.table({
    headers: ["Name", "Role"],
    rows: model.users,
    selectionMode: "single", showGrid: true, sortable: true, alternateRows: true, stretchLast: true, expand: "yes",
    onSelect: (ev) => ctx.send({ type: "row", row: ev.row, col: ev.col }),
});

// Imperative
const tbl = gui.table({ headers: ["Name", "Role"], rows: [["Ada", "Admin"]], expand: "yes" });
tbl.rows = [["Ada", "Admin"], ["Lin", "Editor"]];
```

#### 33. `dial` — Rotary or linear knob control
```js
// Declarative
h.dial({ orientation: "circular", size: "72x72", density: 0.2, onChange: (ev) => ctx.send({ type: "angle", v: Number(ev.target.value) }) });

// Imperative
const knob = gui.dial({ orientation: "circular", size: "72x72", onChange: (ev) => console.log(ev.target.value) });
```

#### 34. `colorBar` — Multi-cell color swatch palette
```js
// Declarative
h.colorBar({
    orientation: "horizontal", numCells: 16, numParts: 2, squared: true, size: "260x64",
    onSelect: (ev) => ctx.send({ type: "color", rgb: ev.target.getId("CELL", ev.cell) }),
});

// Imperative
const pal = gui.colorBar({ numCells: 16, size: "260x64", onSelect: (ev) => console.log(ev.target.getId("CELL", ev.cell)) });
```

#### 35. `colorBrowser` — Interactive HSI color wheel picker
```js
// Declarative
h.colorBrowser({ rgb: model.rgb, size: "240x240", onChange: (ev) => ctx.send({ type: "color", rgb: ev.target.rgb }) });

// Imperative
const wheel = gui.colorBrowser({ rgb: "37 99 235", size: "240x240", onChange: (ev) => console.log(ev.target.rgb) });
```

---

### 8.3 Canvas & Custom Controls (2 Widgets)

#### 36. `canvas` — 2D vector, SVG path & RGBA pixel drawing surface
```js
// Declarative
h.canvas({
    size: "240x140",
    cursor: "crosshair",
    onPointerDown: (ev) => ctx.send({ type: "dot", x: ev.x, y: ev.y }),
    onDraw(g, ev) {
        g.linearGradient(0, 0, ev.width, ev.height, 135, [
            { offset: 0, color: "#0f172a" },
            { offset: 1, color: "#1e293b" },
        ]);
        g.fillStyle = "#38bdf8";
        for (const d of model.dots) g.fillEllipse(d.x - 6, d.y - 6, 12, 12);
    },
});

// Imperative
const pad = gui.canvas({
    size: "240x140",
    transparent: true, // optional per-pixel alpha compositing
    onDraw(g, ev) {
        g.fillStyle = "#2563eb";
        g.fillRoundRect(4, 4, ev.width - 8, ev.height - 8, 10);
    },
});
pad.redraw(); // coalesced microtask repaint
```

#### 37. `surface` — Reactive CSS-styled self-drawn control
```js
// Declarative (CSS stylesheet #name / .class + inline style + optional onPaint)
h.surface("Deploy", {
    name: "deploy-btn",
    className: "primary",
    icon: { svg: "M12 2L4 20l8-4 8 4z", size: 15 },
    checkable: true,
    checked: model.active,
    onClick: () => ctx.send({ type: "deploy" }),
});

// Imperative (reactive Proxy on `btn.style` or shared `gui.reactiveStyle()`)
const btn = gui.surface("Deploy", {
    style: {
        background: "var(--sys-accent)",
        color: "var(--sys-accent-fg)",
        borderRadius: 8,
        padding: "8px 16px",
        cursor: "pointer",
        ":hover": { background: "var(--sys-accent-hover)" },
    },
    onClick: () => {
        btn.style.background = "#10b981";         // repaints automatically!
        btn.style.borderRadius = "9999px";        // coalesced into 1 repaint
    },
});
```

---

### 8.4 Menus (4 Widgets)

#### 38–41. `menu`, `submenu`, `item`, `menuSeparator`
```js
// Declarative (attach to h.dialog via `menu` prop)
const menuBar = h.menu([
    h.submenu("File", h.menu([
        h.item("Open...", { onClick: () => openFile() }),
        h.menuSeparator(),
        h.item("Quit", { onClick: () => ctx.quit(0) }),
    ])),
]);
h.dialog({ title: "App", menu: menuBar }, [h.label("Body")]);

// Imperative
const fileMenu = gui.menu([
    gui.item("Open...", { onClick: () => openFile() }),
    gui.menuSeparator(),
    gui.item("Quit", { onClick: () => gui.quit(0) }),
]);
const bar = gui.menu([gui.submenu("File", fileMenu)]);
const dlg = gui.dialog({ title: "App", menu: bar, children: [gui.label("Body")] });
```

---

### 8.5 Predefined Native Dialogs (5 Imperative Modals)

Predefined OS dialogs are short-lived imperative calls (`popup()` / `show()`, read result, then
`destroy()`). Every `GuiElement` implements `[Symbol.dispose]()`, so you can use `using` to
destroy modals and `clipboard` automatically at block exit! In a declarative MVU app, trigger them
from a button or menu `onClick` handler and dispatch the result back with `ctx.send(...)`.

#### 42. `fileDialog` — Open file, save file, or select folder
```js
// Imperative (or inside a declarative button's onClick)
using dlg = gui.fileDialog({ type: "open", title: "Choose File", filter: "*.js;*.json" });
dlg.popup();
const picked = dlg.get("STATUS") !== "-1" ? dlg.value : null;
if (picked) ctx.send({ type: "filePicked", path: picked });
```

#### 43. `messageDialog` — Native OS alert / confirmation dialog
```js
const dlg = gui.messageDialog({
    type: "question",
    buttons: "yesNo",
    title: "Confirm Delete",
    message: "Delete all completed tasks?",
});
dlg.popup();
const yes = dlg.get("BUTTONRESPONSE") === "1";
dlg.destroy();
if (yes) ctx.send({ type: "clearCompleted" });
```

#### 44. `colorDialog` — Native OS color picker
```js
const dlg = gui.colorDialog({ title: "Pick Accent", value: "37 99 235", showAlpha: true });
dlg.popup();
const ok = dlg.get("STATUS") === "1";
const rgb = dlg.value; // "R G B" (or dlg.valueHex for "#RRGGBB")
dlg.destroy();
if (ok && rgb) ctx.send({ type: "setColor", rgb });
```

#### 45. `fontDialog` — Native OS font chooser
```js
const dlg = gui.fontDialog({ title: "Choose Font", value: "Helvetica, 14" });
dlg.popup();
const font = dlg.get("STATUS") === "1" ? dlg.value : null;
dlg.destroy();
if (font) ctx.send({ type: "setFont", font });
```

#### 46. `progressDialog` — Native cancellable progress dialog
```js
const pdlg = gui.progressDialog({
    title: "Exporting",
    description: "Working...",
    totalCount: 10,
    count: 0,
    onCancel: () => { clearInterval(iv); pdlg.destroy(); },
});
pdlg.show();
let step = 0;
const iv = setInterval(() => {
    pdlg.count = ++step;
    if (step >= 10) { clearInterval(iv); pdlg.destroy(); }
}, 150);
```

---

### 8.6 System & Non-Visual Utilities (4 Widgets)

#### 47. `timer` — Native repeating timer integrated with `onde:loop`
```js
// Imperative (or start/stop from MVU update())
const t = gui.timer(1000, () => app.send({ type: "tick" }));
// Pause or destroy later:
t.run = false;
t.destroy();
```

#### 48. `clipboard` — Read and write the OS clipboard
```js
const clip = gui.clipboard();
clip.text = "Copied from onde!";
const current = clip.textAvailable ? clip.text : "";
clip.destroy();
```

#### 49. `tray` — Native system tray / macOS menu bar status item
```js
const trayMenu = gui.menu([gui.item("Quit", { onClick: () => gui.quit(0) })]);
const tray = gui.tray({
    title: "onde",
    tip: "My Background App",
    menu: trayMenu,
    onClick: (ev) => console.log("tray click", ev.button, ev.doubleClick),
});
// On shutdown: tray.visible = false; tray.destroy();
```

#### 50. `notify` — Native OS desktop notification
```js
const n = gui.notify({
    title: "Build Complete",
    body: "All tests passed in 1.2s.",
    onAction: () => app.send({ type: "focusWindow" }),
});
n.show();
```

---

## 9. Try the Runnable Demos

1. **Todo App (`examples/gui-todo`):** MVU (`gui.app`), `gui.factory` (`TodoRow`), menus, and async
   `todos.json` persistence (plus `ondec bundle` standalone `.app` packaging).
2. **7-Tab Widget Gallery (`examples/gui-gallery`):** Showcases all 50 widgets split cleanly into
   one module per tab (`tabs/basics.js`, `lists.js`, `data.js`, `colors.js`, `layouts.js`,
   `system.js`, `surface.js`).

```sh
./packages/gui-iup/scripts/pack.sh --build
(
  cd examples/gui-gallery
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-*.tar.zst
)
./target/release/onde examples/gui-gallery/app.js
```

---

## 10. When to Use Declarative MVU vs. Imperative & Common Pitfalls

| Situation | Best Tool |
| --- | --- |
| Full app window with interdependent state | **`gui.app` (MVU) + `h.*`** |
| Dynamic lists, rows, feeds, or tabs | **`gui.factory`** embedded in MVU or imperative containers |
| Custom-styled buttons, chips, cards, switches, badges | **`h.surface` / `gui.surface` + `gui.theme.addCss`** |
| Charts, sparklines, image/pixel editors | **`h.canvas` / `gui.canvas`** |
| One-off OS modals or tiny utility scripts | **Imperative (`gui.fileDialog`, `gui.messageDialog`, `gui.dialog`)** |

### Common Pitfalls

- **Don't mutate `model` in place:** `gui.app()` checks `Object.is(next, model)` to decide whether
  to re-render. Always return a new object (`{ ...model, count: model.count + 1 }`).
- **Unknown properties fail loudly:** Writing `btn.expnd = "horizontal"` throws `TypeError`. Use
  `el.set("RAW_ATTR", "val")` / `el.get("RAW_ATTR")` for uncommon raw IUP attributes.
- **Preventing window close:** Return `false` from `onClose` (in `gui.app` or `dialog`) to veto
  closing (e.g., to ask *"Save unsaved changes?"*).
- **Populating `tree`:** Call `setId("TITLE", 0, ...)` / `ADDBRANCH` / `ADDLEAF` **after** the
  dialog is mapped (`show()` or `map()`), inserting siblings in reverse order with `LASTADDNODE`.
- **Running with `--permission`:** Loading `@onde/gui-iup` requires `--allow-ffi` and
  `--allow-fs-read=<your-project>` (plus `--allow-fs-write=<store>` if your app writes files).
