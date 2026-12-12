# Layouts & Containers (`@onde/gui-iup`)

Covers all 17 layout & container widgets shown across Tab 5 (*Layouts*) of
[examples/gui-gallery/tabs/layouts.js](../../../examples/gui-gallery/tabs/layouts.js) and
[examples/gui-gallery/app.js](../../../examples/gui-gallery/app.js).

> [← Colors](colors.md) · [GUI Reference Home](README.md) · [Next: Menus, Dialogs & System →](system.md)

---

## `dialog`

Top-level native OS window.

- **Declarative:** `h.dialog(props?, children[])`
- **Imperative:** `gui.dialog(options?)` (pass `children: [...]` or `child: el` inside `options`, then call `dlg.show()` or `dlg.showXY()`)

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` | `string` | `TITLE` | Window title bar text. |
| `size` | `string` | `RASTERSIZE` | Initial window size `"WxH"`. |
| `position` | `string` | `SCREENPOSITION` | Screen coordinates `"X,Y"`. |
| `minSize` / `maxSize` | `string` | `MINSIZE` / `MAXSIZE` | Minimum / maximum resize bounds. |
| `resizable` | `boolean` | `RESIZE` | Allow user resizing (`true` by default). |
| `shrink` | `boolean` | `SHRINK` | Allow shrinking smaller than children's natural size (`false` by default — auto `minSize` prevents clipping). |
| `margin` | `string` | `MARGIN` | Inner window padding `"HxV"` (e.g., `"12x12"`). |
| `topmost` | `boolean` | `TOPMOST` | Float above other windows. |
| `menu` | `VNode \| GuiElement \| null` | `MENU` | Native menu bar (`h.menu` / `gui.menu`). |
| `onClose` | `EventHandler` | `CLOSE_CB` | Return `false` to prevent the window from closing. |
| `onResize` | `EventHandler` | `RESIZE_CB` | Receives `ev.width`, `ev.height`. |
| `onAppearanceChange` | `EventHandler` | `APPEARANCECHANGED_CB` | Receives `ev.dark` (`boolean`); also refreshes `gui.theme` automatically. |

```js
// Declarative
h.dialog({ title: "Editor", size: "720x520", minSize: "520x360", margin: "12x12", menu: menuBar }, [
    h.vbox({ gap: 8, expand: "yes" }, [/* ... */]),
]);

// Imperative
const dlg = gui.dialog({
    title: "Editor",
    size: "720x520",
    margin: "12x12",
    children: [gui.label("Hello")],
    onClose: () => {
        if (hasUnsavedChanges) return false; // veto close
    },
});
dlg.show();
```

**Pitfalls:**
- By default (`shrink: false`), `@onde/gui-iup` computes an automatic `minSize` from the dialog's natural child dimensions (including when `expander` or `sbox` resizes) so users cannot shrink a window small enough to clip controls. Set `shrink: true` only if you intentionally want clipping.

---

## `vbox` & `hbox`

Vertical stack (`vbox`) and horizontal row (`hbox`) layout boxes.

- **Declarative:** `h.vbox(props?, children[])` · `h.hbox(props?, children[])`
- **Imperative:** `gui.vbox(children[], options?)` · `gui.hbox(children[], options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `gap` | `number` | `NGAP` | Non-inheritable pixel spacing between children (does not leak to nested boxes). |
| `margin` | `string` | `NMARGIN` | Non-inheritable inner padding `"HxV"` (e.g. `"10x10"`). |
| `homogeneous` | `boolean` | `HOMOGENEOUS` | Give all children equal width (`hbox`) or height (`vbox`). |
| `align` | `AlignValue` | `ALIGNMENT` | Cross-axis alignment (`"left"`, `"center"`, `"right"`, `"top"`, `"bottom"`). |

```js
// Declarative
h.vbox({ gap: 8, margin: "12x12", expand: "yes" }, [
    h.hbox({ gap: 8, expand: "horizontal" }, [h.label("Search:"), h.text({ expand: "horizontal" })]),
    h.label("Results"),
]);

// Imperative
const row = gui.hbox([gui.button("Cancel"), gui.fill(), gui.button("OK")], { gap: 8, expand: "horizontal" });
const col = gui.vbox([row], { gap: 8, margin: "12x12", expand: "yes" });
```

---

## `grid`

Multi-column / multi-row form grid (`IupGridBox`).

- **Declarative:** `h.grid(props?, children[])`
- **Imperative:** `gui.grid(children[], options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `columns` / `numdiv` | `number` | `NUMDIV` | Number of columns (when `orientation` is `"horizontal"`, the default). |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Fill direction across rows (`"horizontal"`) or columns (`"vertical"`). |
| `gapcol` / `gaplin` | `number` | `GAPCOL` / `GAPLIN` | Horizontal / vertical cell gaps in pixels. |
| `homogeneous` | `boolean` | `HOMOGENEOUS` | Equal cell dimensions. |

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

---

## `zbox`

Card stack showing one child at a time (e.g., wizards, multi-step forms).

- **Declarative:** `h.zbox(props?, children[])`
- **Imperative:** `gui.zbox(children[], options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `valuePos` | `number` | `VALUEPOS` | 0-based index of the visible child. |
| `value` | `string` | `VALUE` | Named handle of the visible child (alternative to `valuePos`). |

```js
// Declarative
h.zbox({ valuePos: model.page, expand: "horizontal" }, [
    h.label("Step 1 — Welcome"),
    h.label("Step 2 — Settings"),
    h.label("Step 3 — Done"),
]);

// Imperative
const deck = gui.zbox([gui.label("Page 0"), gui.label("Page 1")], { valuePos: 0 });
deck.valuePos = 1;
```

---

## `multiBox`

Flow layout that wraps children onto new lines when space runs out.

- **Declarative:** `h.multiBox(props?, children[])`
- **Imperative:** `gui.multiBox(children[], options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Flow direction. |
| `margin` | `string` | `NMARGIN` | Non-inheritable inner padding `"HxV"`. |
| `gapHoriz` / `gapVert` | `number` | `NGAPHORIZ` / `NGAPVERT` | Non-inheritable horizontal / vertical wrap gaps. |

```js
// Declarative
h.multiBox({ orientation: "horizontal", gapHoriz: 6, gapVert: 6, expand: "yes" }, [
    h.button("QuickJS"), h.button("FFI"), h.button("IUP 4.1"), h.button("Cocoa"),
]);

// Imperative
const tags = gui.multiBox([gui.button("QuickJS"), gui.button("FFI")], { gapHoriz: 6, gapVert: 6 });
```

---

## `cbox`

Absolute-coordinate canvas container; children set `cx` and `cy` in pixels.

- **Declarative:** `h.cbox(props?, children[])`
- **Imperative:** `gui.cbox(children[], options?)`

```js
// Declarative
h.cbox({ size: "220x64" }, [
    h.label("(8, 6)", { cx: 8, cy: 6 }),
    h.label("(96, 30)", { cx: 96, cy: 30 }),
]);

// Imperative
const abs = gui.cbox([gui.label("Top-left", { cx: 8, cy: 6 })], { size: "220x64" });
```

---

## `frame`

Titled border group box (`NSBox` card on macOS).

- **Declarative:** `h.frame(props?, child)` or `h.frame(child, props?)`
- **Imperative:** `gui.frame(child?, options?)`

```js
// Declarative
h.frame({ title: "Profile", margin: "10x10", expand: "horizontal" }, h.label("Alice"));

// Imperative
const box = gui.frame(gui.label("Alice"), { title: "Profile", margin: "10x10", expand: "horizontal" });
```

---

## `scroll`

Scrollable viewport wrapping a single child (or a mounted `gui.factory` container).

- **Declarative:** `h.scroll(props?, child)` or `h.scroll(child, props?)`
- **Imperative:** `gui.scroll(child?, options?)`

```js
// Declarative
h.scroll({ expand: "yes" }, h.vbox({ gap: 6 }, rows));

// Imperative
const scroller = gui.scroll(gui.vbox(rows, { gap: 6 }), { expand: "yes" });
```

---

## `expander`

Collapsible disclosure panel revealing or hiding a single child.

- **Declarative:** `h.expander(props?, child)` or `h.expander(child, props?)`
- **Imperative:** `gui.expander(child?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` | `string` | `TITLE` | Header caption. |
| `state` | `"open" \| "close"` | `STATE` | Expanded or collapsed (`gui.ExpanderState.*`). |
| `barPosition` | `"top" \| "bottom" \| "left" \| "right"` | `BARPOSITION` | Header bar placement (`gui.BarPosition.*`). |
| `barSize` | `number` | `BARSIZE` | Header bar thickness. |
| `onOpenClose` | `EventHandler` | `OPENCLOSE_CB` | Receives `ev.open` (`boolean`). |

```js
// Declarative
h.expander(
    { title: "Advanced", state: model.open ? "open" : "close", barPosition: "top", onOpenClose: (ev) => ctx.send({ type: "exp", open: ev.open }) },
    h.label("Hidden details"),
);

// Imperative
const exp = gui.expander(gui.label("Hidden details"), { title: "Advanced", state: "open" });
exp.state = "close";
```

---

## `sbox`

Single-edge user-resizable container with a draggable sash along one border.

- **Declarative:** `h.sbox(props?, child)` or `h.sbox(child, props?)`
- **Imperative:** `gui.sbox(child?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `direction` | `"north" \| "south" \| "east" \| "west"` | `DIRECTION` | Resizable border edge (`gui.Direction.*`). |
| `showGrip` | `boolean` | `SHOWGRIP` | Display drag grip handle. |
| `barSize` / `color` | `number` / `string` | `BARSIZE` / `COLOR` | Sash thickness and `"R G B"` color. |

```js
// Declarative
h.sbox({ direction: "east", showGrip: true }, h.frame({ title: "Sidebar" }, h.label("Drag edge")));

// Imperative
const sb = gui.sbox(gui.frame(gui.label("Drag edge"), { title: "Sidebar" }), { direction: "east", showGrip: true });
```

---

## `detachBox`

Tear-off container whose child can be dragged out into a floating window and docked back in.

- **Declarative:** `h.detachBox(props?, child)` or `h.detachBox(child, props?)`
- **Imperative:** `gui.detachBox(child?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Grip bar direction. |
| `showGrip` | `boolean` | `SHOWGRIP` | Draw drag grip. |
| `barSize` / `color` | `number` / `string` | `BARSIZE` / `COLOR` | Grip bar thickness and `"R G B"` color. |
| `restoreWhenClosed` | `boolean` | `RESTOREWHENCLOSED` | Dock child back when floating window closes. |
| `onDetached` / `onRestored` | `EventHandler` | `DETACHED_CB` / `RESTORED_CB` | Receive `ev.x`, `ev.y`. |

```js
// Declarative
h.detachBox(
    { orientation: "vertical", showGrip: true, restoreWhenClosed: true, onDetached: (ev) => ctx.send({ type: "status", text: `Floating at (${ev.x}, ${ev.y})` }) },
    h.hbox({ gap: 8 }, [h.button("Cut"), h.button("Copy")]),
);

// Imperative
const dock = gui.detachBox(gui.hbox([gui.button("Cut"), gui.button("Copy")], { gap: 8 }), {
    orientation: "vertical", showGrip: true, restoreWhenClosed: true,
});
```

---

## `popover`

Floating native popover (`NSPopover` on macOS) anchored to another widget.

- **Declarative:** `h.popover(props?, child)` (control visibility via `ref`)
- **Imperative:** `gui.popover(child?, options?)` (most common; open with `.show()`, close with `.hide()` / `.destroy()`)

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `anchor` | `GuiElement \| null` | `ANCHOR` | Target element the popover points to. |
| `placement` | `"top" \| "bottom" \| "left" \| "right"` | `PLACEMENT` | Popover edge (`gui.Placement.*`). |
| `arrow` | `boolean` | `ARROW` | Show pointer arrow. |
| `autoHide` | `boolean` | `AUTOHIDE` | Dismiss when clicking outside. |
| `offsetX` / `offsetY` | `number` | `OFFSETX` / `OFFSETY` | Position nudge in pixels. |
| `onShow` | `EventHandler` | `SHOW_CB` | Fires when shown/hidden (`ev.state`). |

```js
// Imperative (typically triggered from a button with a `ref` in MVU)
const pop = gui.popover(gui.vbox([gui.label("Quick Help")], { margin: "12x12" }), {
    anchor: anchorRef.current,
    placement: "bottom",
    arrow: true,
    autoHide: true,
});
pop.show();
// Clean up on app exit: pop.destroy();
```

---

## `tabs`

Native tabbed pages. Set `tabTitle` on each direct child.

- **Declarative:** `h.tabs(props?, children[])`
- **Imperative:** `gui.tabs(children[], options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `valuePos` | `number` | `VALUEPOS` | 0-based active tab index. |
| `showClose` | `boolean` | `SHOWCLOSE` | Show a native close button on each tab. |
| `showCloseOnHover` | `boolean` | `SHOWCLOSEONHOVER` | macOS: show the close button only while hovering the tab. |
| `onTabChange` | `EventHandler` | `TABCHANGEPOS_CB` | Receives `ev.index` and `ev.previousIndex` (0-based). |
| `onTabClose` | `EventHandler` | `TABCLOSE_CB` | Receives `ev.pos` (0-based tab index). The C trampoline returns `IUP_IGNORE`; remove the page from your model yourself. |

```js
// Declarative
h.tabs({ expand: "yes", onTabChange: (ev) => ctx.send({ type: "tab", index: ev.index }) }, [
    h.vbox({ tabTitle: "General" }, [h.label("General")]),
    h.vbox({ tabTitle: "About" }, [h.label("About")]),
]);

// Imperative
const tabs = gui.tabs([
    gui.vbox([gui.label("General")], { tabTitle: "General" }),
    gui.vbox([gui.label("About")], { tabTitle: "About" }),
], { expand: "yes" });

// Dynamic, closable editor tabs: key every page and re-apply the selection after
// the new page has been inserted.
const tabsRef = { current: null };
h.tabs({
    ref: tabsRef,
    valuePos: model.activeIndex,
    expand: "yes",
    showClose: true,
    showCloseOnHover: true,
    onTabChange: (ev) => ctx.send({ type: "tab", index: ev.index }),
    onTabClose: (ev) => ctx.send({ type: "close", index: ev.pos }),
}, model.tabs.map((tab) => h.vbox({ key: tab.path, tabTitle: tab.name }, [
    h.text({ value: tab.content }),
])));
```

**Pitfalls:**
- **Key page children.** Unkeyed pages are reconciled by position; adding/removing/reordering tabs can reuse the wrong native page.
- `VALUEPOS` is patched before new children are inserted. If you add a tab, set `valuePos` again once the page exists (e.g. via a `ref` in a `setTimeout`) or IUP may keep the old page selected. This also matters before calling `el.focus()` on the new page.
- `onTabClose` is queued asynchronously and the C trampoline returns `IUP_IGNORE`; the tab stays until **your model** removes it. Do not expect IUP's default hide behaviour. This is why a closed file can be reopened cleanly.
- `showCloseOnHover` is the native hover effect: the × appears over the tab. IUP tab buttons do not support CSS `:hover` styling; use a `surface` button for a fully custom hover look.

---

## `split`

Two-pane resizable split view.

- **Declarative:** `h.split(props, firstChild, secondChild)` *(pass `{}` or `null` if no props, or `h.split([firstChild, secondChild], props?)`)*
- **Imperative:** `gui.split(firstChild?, secondChild?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | `"vertical"` puts a vertical divider between left/right panes; `"horizontal"` stacks top/bottom. |
| `value` | `number` | `VALUE` | Divider position from `0` to `1000` (e.g., `500` = 50%). |

```js
// Declarative
h.split({ orientation: "vertical", value: 350, expand: "yes" }, h.label("Left"), h.label("Right"));

// Imperative
const pane = gui.split(gui.label("Left"), gui.label("Right"), { orientation: "vertical", value: 350, expand: "yes" });
```

**Usage notes:**
- **`orientation` naming is divider-based:** `"vertical"` = a vertical bar, so panes sit left/right;
  `"horizontal"` = a horizontal bar, so panes stack top/bottom.
- Give **both panes `expand`** on the axis they should fill; otherwise one pane keeps its natural
  size when the window grows.
- Set `minSize` on a direct pane (e.g. `"x160"` for a console, `"232x"` for a sidebar) so shrinking
  the window cannot collapse the useful area. `split` respects child `MINSIZE`.

---

## `fill` & `space`

Empty layout spacers: `fill` expands flexibly to push siblings apart; `space` occupies a fixed `"WxH"` size.

```js
// Declarative
h.hbox({ expand: "horizontal" }, [h.button("Back"), h.space({ size: "12x1" }), h.button("Next"), h.fill(), h.button("Help")]);

// Imperative
const row = gui.hbox([gui.button("Back"), gui.space({ size: "12x1" }), gui.fill(), gui.button("Help")], { expand: "horizontal" });
```
