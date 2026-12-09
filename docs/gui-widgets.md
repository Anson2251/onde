# `@onde/gui-iup` Widget Reference

Complete reference for all 25 widgets currently exposed by **`@onde/gui-iup`** (IUP 4.1.0).

- **Overview & lifecycle API:** [docs/gui-plugin.md](gui-plugin.md)
- **Beginner MVU & `factory` tutorial:** [docs/gui-guide.md](gui-guide.md)
- **Complete demo app:** [examples/gui-todo/](../examples/gui-todo/README.md)
- **TypeScript definitions:** [packages/gui-iup/index.d.ts](../packages/gui-iup/index.d.ts)

---

## Quick Index

| Category | Widget | Imperative | Declarative (`h.*`) | Underlying IUP Class |
| --- | --- | --- | --- | --- |
| **Containers & Layout** | [Dialog](#dialog) | `gui.dialog(opts)` | `h.dialog(opts, children)` | `IupDialog` |
| | [VBox](#vbox) | `gui.vbox(children, opts)` | `h.vbox(opts, children)` | `IupVbox` |
| | [HBox](#hbox) | `gui.hbox(children, opts)` | `h.hbox(opts, children)` | `IupHbox` |
| | [Grid](#grid) | `gui.grid(children, opts)` | `h.grid(opts, children)` | `IupGridBox` |
| | [Frame](#frame) | `gui.frame(child, opts)` | `h.frame(opts, child)` | `IupFrame` |
| | [Scroll](#scroll) | `gui.scroll(child, opts)` | `h.scroll(opts, child)` | `IupScrollBox` |
| | [Tabs](#tabs) | `gui.tabs(children, opts)` | `h.tabs(opts, children)` | `IupTabs` |
| | [Split](#split) | `gui.split(c1, c2, opts)` | `h.split(opts, c1, c2)` | `IupSplit` |
| | [Fill](#fill) | `gui.fill()` | `h.fill()` | `IupFill` |
| | [Space](#space) | `gui.space(opts)` | `h.space(opts)` | `IupSpace` |
| **Controls** | [Label](#label) | `gui.label(text, opts)` | `h.label(text, opts)` | `IupLabel` |
| | [Button](#button) | `gui.button(text, opts)` | `h.button(text, opts)` | `IupButton` |
| | [Text](#text) | `gui.text(opts)` | `h.text(opts)` | `IupText` |
| | [Toggle](#toggle) | `gui.toggle(title, opts)` | `h.toggle(title, opts)` | `IupToggle` |
| | [List](#list) | `gui.list(opts)` | `h.list(opts)` | `IupList` |
| | [Progress](#progress) | `gui.progress(opts)` | `h.progress(opts)` | `IupProgressBar` |
| | [Slider](#slider) | `gui.slider(opts)` | `h.slider(opts)` | `IupVal` |
| | [Separator](#separator) | `gui.separator()` | `h.separator()` | `IupSeparator` |
| **Menus & Dialogs** | [Menu](#menu) | `gui.menu(children)` | `h.menu(children)` | `IupMenu` |
| | [Submenu](#submenu) | `gui.submenu(title, child)` | `h.submenu(title, child)` | `IupSubmenu` |
| | [Item](#item) | `gui.item(title, opts)` | `h.item(title, opts)` | `IupMenuItem` |
| | [MenuSeparator](#menuseparator) | `gui.menuSeparator()` | `h.menuSeparator()` | `IupMenuSeparator` |
| | [FileDialog](#filedialog) | `gui.fileDialog(opts)` | *(imperative modal)* | `IupFileDlg` |
| | [MessageDialog](#messagedialog) | `gui.messageDialog(opts)` | *(imperative modal)* | `IupMessageDlg` |
| **Non-Visual** | [Timer](#timer) | `gui.timer(ms, handler)` | *(imperative)* | `IupTimer` |

---

## Shared Concepts

### Common Properties (`CommonProps`)

Accepted by all visual containers and controls (both in options objects and via proxy getters/setters `el.<prop>`):

| Property | Type | IUP Attribute | Description |
| --- | --- | --- | --- |
| `size` | `string` | `RASTERSIZE` | Size in **pixels**: `"WxH"` (e.g. `"320x200"`), `"Wx"` (width only, e.g. `"80x"`), or `"xH"` (height only, e.g. `"x32"`). |
| `rastersize` | `string` | `RASTERSIZE` | Alias of `size` (pixels). |
| `font` | `string` | `FONT` | Font specification, e.g. `"Helvetica, Bold 16"`, `"Menlo, 12"`. |
| `expand` | `ExpandValue` | `EXPAND` | How the widget grows into extra container space (`"no"`, `"yes"`, `"horizontal"`, `"vertical"`, `"horizontalFree"`, `"verticalFree"`). |
| `align` | `AlignValue` | `ALIGNMENT` | Content/child alignment (`"left"`, `"center"`, `"right"`, `"top"`, `"bottom"`). |
| `visible` | `boolean` | `VISIBLE` | Show (`true`) or hide (`false`) the widget. |
| `active` | `boolean` | `ACTIVE` | Enable (`true`) or disable (`false`) user interaction. |
| `tip` | `string` | `TIP` | Native hover tooltip text. |
| `tabTitle` | `string` | `TABTITLE` | Tab label when this widget is a direct child of `tabs`. |
| `onKey` | `EventHandler` | `K_ANY` | Key press callback (`ev.key` receives the IUP key code). |
| `key` | `string \| number` | *(VNode only)* | Stable reconciliation identity inside declarative `h.*` lists. |
| `ref` | `fn \| { current }` | *(VNode only)* | Receives the underlying `GuiElement` on mount and `null` on unmount. |

> **Strict property validation:** Writing an unknown property on an element proxy (e.g. `btn.expnd = "yes"`) throws `TypeError`. Use `el.set("ATTR", value)` and `el.get("ATTR")` as an escape hatch for any raw IUP attribute not listed here.

### String-Literal Enums

Enum attributes accept either canonical lowercase string literals or the matching `gui.*` constant (they are strictly equal: `"horizontal" === gui.Expand.Horizontal`). Invalid strings throw `TypeError`.

| Enum | Allowed Values |
| --- | --- |
| `gui.Align` | `"left"`, `"center"`, `"right"`, `"top"`, `"bottom"` |
| `gui.Expand` | `"no"`, `"yes"`, `"horizontal"`, `"vertical"`, `"horizontalFree"`, `"verticalFree"` |
| `gui.Resize` | `"no"`, `"yes"` |
| `gui.Orientation` | `"horizontal"`, `"vertical"` |
| `gui.DialogType` | `"open"`, `"save"`, `"dir"` |
| `gui.MessageType` | `"info"`, `"error"`, `"warning"`, `"question"` |
| `gui.MessageButtons` | `"ok"`, `"okCancel"`, `"retryCancel"`, `"yesNo"`, `"yesNoCancel"` |

### `GuiElement` Methods

Every imperative widget constructor (and every VNode `ref`) returns a `Proxy` wrapping `Element`:

- **Attributes:** `el.get(attr)`, `el.set(attr, value)` (chainable)
- **Events:** `el.on(event, handlerOrMsg)`, `el.off(event)` (chainable)
- **Tree mutation:** `el.append(child)`, `el.insert(refChild, child)`, `el.detach()` (accepts `GuiElement` or a mounted `gui.factory` instance)
- **Layout & visibility:** `el.map()`, `el.refresh()`, `el.show()`, `el.showXY(x?, y?)`, `el.popup(x?, y?)`, `el.hide()`, `el.destroy()`

### Event Handlers & `GuiEvent` Payload

Every `on*` prop and `el.on(event, handler)` accepts either:
1. A JS function `(ev) => ...`
2. A positive integer enum variant from `gui.enum("Msg", { ... })` (routed to `gui.dispatch((msg, ev) => ...)` or `gui.app`'s `update(model, msg, ev, ctx)`)
3. `null` (detaches the handler)

Event object shape:
```ts
{
  target: GuiElement | null, // widget that emitted the event
  callback: string,          // native IUP callback name (e.g. "ACTION", "VALUECHANGED_CB")
  arg1: number,              // raw integer arg 1
  arg2: number,              // raw integer arg 2
  checked?: boolean,         // toggle onClick (ACTION)
  index?: number,            // list onSelect/onDblClick (1-based), tabs onTabChange (0-based)
  previousIndex?: number,    // tabs onTabChange (0-based)
  selected?: boolean,        // list onSelect
  key?: number,              // onKey (K_ANY)
  width?: number,            // dialog onResize (RESIZE_CB)
  height?: number,           // dialog onResize (RESIZE_CB)
}
```

### Layout & Sizing Notes

- **Pixels everywhere:** `size` maps to `RASTERSIZE` (pixels), matching `minSize` (`MINSIZE`) and `maxSize` (`MAXSIZE`).
- **Non-inheritable box spacing:** `margin` and `gap` on `vbox`, `hbox`, and `grid` map to `NMARGIN` and `NGAP` so spacing on an outer container does **not** leak into nested child boxes.
- **Buttons do not expand by default:** `button` sets `EXPAND="NO"` unless you explicitly pass `expand`.
- **Automatic dialog minimum size:** By default, `dialog` computes its native `MINSIZE` from its content's natural size plus window decorations on `show()`, `showXY()`, and `refresh()`, preventing users from resizing a window small enough to clip widgets. Opt out with `shrink: true`, or raise the floor with `minSize: "480x360"`.
- **Smooth shrinking:** On `show()` / `showXY()`, `dialog` opens at its initial `size` and then clears `USERSIZE` so shrinking back down toward `MINSIZE` reflows inner containers cleanly.

---

## Containers & Layout

### `dialog`

Top-level native OS window.

- **Imperative:** `gui.dialog(options?)`
- **Declarative:** `h.dialog(props?, children?)` (if multiple direct children are passed, they are automatically wrapped in an internal `vbox`)

**Props (in addition to `CommonProps`):**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` | `string` | `TITLE` | Window title bar text. |
| `position` | `string` | `SCREENPOSITION` | Screen position `"X,Y"`. |
| `margin` | `string` | `MARGIN` | Outer padding `"HxV"` (pixels), e.g. `"16x16"`. |
| `minSize` | `string` | `MINSIZE` | Minimum window size `"WxH"` (pixels); combined with auto min size unless `shrink: true`. |
| `maxSize` | `string` | `MAXSIZE` | Maximum window size `"WxH"` (pixels). |
| `resizable` | `boolean` | `RESIZE` | Allow window resizing (`true` by default). |
| `shrink` | `boolean` | `SHRINK` | Allow shrinking smaller than content natural size (`false` by default). |
| `topmost` | `boolean` | `TOPMOST` | Keep window above other windows. |
| `menu` | `GuiElement \| VNode \| null` | `MENU` | Native menu bar (`gui.menu` / `h.menu`). |
| `child` / `children` | `GuiChild \| GuiChild[]` | *(imperative)* | Root child (or array wrapped in a `vbox`). |

**Events:**
- `onClose` (`CLOSE_CB`) — Return `false` or `gui.constants.IUP_IGNORE` to veto closing. Otherwise the dialog is destroyed, and if it was the last open dialog with `quitOnLastWindow: true`, `gui.quit(0)` runs automatically.
- `onResize` (`RESIZE_CB`) — Receives `ev.width` and `ev.height` (client pixels).
- `onKey` (`K_ANY`)

```js
h.dialog({ title: "Settings", size: "420x320", minSize: "360x260", margin: "16x16" }, [
    h.vbox({ gap: 10, expand: "yes" }, [
        h.label("Preferences", { font: "Helvetica, Bold 18" }),
        h.fill(),
        h.button("Close", { onClick: () => app.quit(0) }),
    ]),
]);
```

---

### `vbox`

Stacks children vertically from top to bottom.

- **Imperative:** `gui.vbox(children?, options?)`
- **Declarative:** `h.vbox(props?, children?)` or `h.vbox(children)`

**Box Props (in addition to `CommonProps`):**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `gap` | `number \| string` | `NGAP` | Vertical spacing between children in pixels (non-inheritable). |
| `margin` | `string` | `NMARGIN` | Inner padding `"HxV"` in pixels, e.g. `"12x8"` (non-inheritable). |
| `homogeneous` | `boolean` | `HOMOGENEOUS` | Give every child equal height (`true`) or natural height (`false`). |

```js
h.vbox({ gap: 8, margin: "8x8", expand: "yes" }, [
    h.label("Top"),
    h.label("Bottom"),
]);
```

---

### `hbox`

Arranges children horizontally from left to right.

- **Imperative:** `gui.hbox(children?, options?)`
- **Declarative:** `h.hbox(props?, children?)` or `h.hbox(children)`

**Box Props:** Same as [`vbox`](#vbox) (`gap` → `NGAP`, `margin` → `NMARGIN`, `homogeneous` → `HOMOGENEOUS`, plus `CommonProps`).

```js
h.hbox({ gap: 8, expand: "horizontal" }, [
    h.text({ expand: "horizontal", placeholder: "Search..." }),
    h.button("Go", { size: "64x" }),
]);
```

---

### `grid`

Arranges children in a two-dimensional rows-and-columns grid.

- **Imperative:** `gui.grid(children?, options?)`
- **Declarative:** `h.grid(props?, children?)` or `h.grid(children)`

**Props (in addition to `BoxProps`):**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `columns` | `number` | `NUMDIV` | Number of columns (when `orientation` is `"horizontal"`, the default). |
| `numdiv` | `number` | `NUMDIV` | Alias of `columns`. |
| `orientation` | `OrientationValue` | `ORIENTATION` | Fill direction: `"horizontal"` (row-major) or `"vertical"` (column-major). |
| `gapcol` | `number \| string` | `GAPCOL` | Horizontal gap between columns (pixels). |
| `gaplin` | `number \| string` | `GAPLIN` | Vertical gap between rows (pixels). |

```js
h.grid({ columns: 2, gapcol: 12, gaplin: 8, expand: "horizontal" }, [
    h.label("Host:"),
    h.text({ value: "localhost", expand: "horizontal" }),
    h.label("Port:"),
    h.text({ value: "8080", expand: "horizontal" }),
]);
```

---

### `frame`

Draws a native titled border around a single child.

- **Imperative:** `gui.frame(child?, options?)`
- **Declarative:** `h.frame(props?, child?)` or `h.frame(child, props?)`

**Props (in addition to `CommonProps`):**
- `title` (`TITLE`): Optional border caption.
- `margin` (`MARGIN`): Padding inside the frame `"HxV"`.

```js
h.frame({ title: "Connection", margin: "10x10", expand: "horizontal" },
    h.vbox({ gap: 6 }, [
        h.toggle("Use TLS", { checked: true }),
    ]),
);
```

---

### `scroll`

Scrollable viewport wrapping a single child (commonly a `vbox` or a mounted `gui.factory` collection).

- **Imperative:** `gui.scroll(child?, options?)`
- **Declarative:** `h.scroll(props?, child?)` or `h.scroll(child, props?)`

**Props:** `CommonProps` (usually `expand: "yes"` and an optional `size` floor like `"x220"`).

```js
h.scroll({ expand: "yes", size: "x200" }, todoList);
```

---

### `tabs`

Tabbed container where each direct child is a tab page whose label comes from its `tabTitle` prop.

- **Imperative:** `gui.tabs(children?, options?)`
- **Declarative:** `h.tabs(props?, children?)` or `h.tabs(children)`

**Props:** `CommonProps` (set `tabTitle: "General"` on each child).

**Events:**
- `onChange` (`VALUECHANGED_CB`) — Fires when the active tab changes.
- `onTabChange` (`TABCHANGEPOS_CB`) — Receives `ev.index` (new 0-based tab index) and `ev.previousIndex`.

```js
h.tabs({ expand: "yes", onTabChange: (ev) => console.log("tab:", ev.index) }, [
    h.vbox({ tabTitle: "General", margin: "12x12" }, [h.label("General settings")]),
    h.vbox({ tabTitle: "Advanced", margin: "12x12" }, [h.label("Advanced settings")]),
]);
```

---

### `split`

Resizable two-pane splitter with a draggable divider.

- **Imperative:** `gui.split(child1?, child2?, options?)`
- **Declarative:** `h.split(props?, child1?, child2?)` or `h.split([child1, child2], props?)`

**Props (in addition to `CommonProps`):**
- `orientation` (`ORIENTATION`): `"vertical"` (left/right panes) or `"horizontal"` (top/bottom panes).
- `value` (`VALUE`): Divider position from `0` to `1000` (e.g. `300` = 30%).

```js
h.split(
    { orientation: "vertical", value: 300, expand: "yes" },
    h.list({ items: ["Inbox", "Sent", "Archive"], expand: "yes" }),
    h.text({ multiline: true, expand: "yes" }),
);
```

---

### `fill`

Flexible invisible spacer that expands to absorb leftover space in an `hbox` or `vbox` (like CSS `flex-grow: 1`).

- **Imperative:** `gui.fill()`
- **Declarative:** `h.fill()`

```js
h.hbox({ expand: "horizontal" }, [
    h.label("3 items left"),
    h.fill(),
    h.button("Clear completed"),
]);
```

---

### `space`

Fixed-size invisible spacer.

- **Imperative:** `gui.space(options?)`
- **Declarative:** `h.space(props?)`

**Props:** `CommonProps` (typically `size: "16x16"` or `size: "x12"`).

---

## Controls

### `label`

Static (or dynamically updated) single- or multi-line text label.

- **Imperative:** `gui.label(text?, options?)`
- **Declarative:** `h.label(text, props?)` or `h.label(props)`

**Props (in addition to `CommonProps`):**
- `text` / `title` (`TITLE`): Displayed text string.

> **macOS note:** `@onde/gui-iup` caches `font` and `align` and re-applies them automatically on `TITLE` updates so Cocoa does not reset label styling when text changes.

```js
h.label("42 tasks remaining", { font: "Helvetica, Bold 14", align: "center", expand: "horizontal" });
```

---

### `button`

Native push button. Defaults to `expand: "no"`.

- **Imperative:** `gui.button(text?, options?)`
- **Declarative:** `h.button(text, props?)` or `h.button(props)`

**Props (in addition to `CommonProps`):**
- `text` / `title` (`TITLE`): Button caption.

**Events:**
- `onClick` (`ACTION`) — Fires when clicked or activated via keyboard.
- `onKey` (`K_ANY`)

```js
h.button("Add Task", { size: "96x", onClick: () => app.send({ type: "add" }) });
```

---

### `text`

Single-line input field or multi-line text editor.

- **Imperative:** `gui.text(options?)`
- **Declarative:** `h.text(props?)`

**Props (in addition to `CommonProps`):**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `value` | `string` | `VALUE` | Current text content. Skips redundant writes when unchanged so the caret position stays intact during MVU updates. |
| `multiline` | `boolean` | `MULTILINE` | Set `true` for a multi-line text area (must be set at creation time). |
| `readonly` | `boolean` | `READONLY` | Prevent user editing while allowing copy/selection. |
| `password` | `boolean` | `PASSWORD` | Mask characters (single-line only). |
| `placeholder` | `string` | `CUEBANNER` | Faint hint shown when empty. |
| `visibleColumns` | `number` | `VISIBLECOLUMNS` | Preferred width in character columns. |
| `visibleLines` | `number` | `VISIBLELINES` | Preferred height in lines (multiline). |

**Events:**
- `onChange` (`VALUECHANGED_CB`) — Fires after every edit. Read the updated text via `ev.target.value`.
- `onKey` (`K_ANY`) — Fires on key press (`ev.key === 13` for Return/Enter).

```js
h.text({
    value: model.draft,
    placeholder: "What needs to be done?",
    expand: "horizontal",
    onChange: (ev) => app.send({ type: "draft", value: ev.target.value }),
    onKey: (ev) => { if (ev.key === 13) app.send({ type: "add" }); },
});
```

---

### `toggle`

Native checkbox with label.

- **Imperative:** `gui.toggle(title?, options?)`
- **Declarative:** `h.toggle(title, props?)` or `h.toggle(props)`

**Props (in addition to `CommonProps`):**
- `text` / `title` (`TITLE`): Label beside the checkbox.
- `checked` (`boolean` ↔ `VALUE` `"ON"`/`"OFF"`): Checked state.

**Events:**
- `onChange` (`VALUECHANGED_CB`) — Fires when toggled; read `ev.target.checked`.
- `onClick` (`ACTION`) — Fires when toggled; receives `ev.checked` (`boolean`).
- `onKey` (`K_ANY`)

```js
h.toggle("Dark mode", {
    checked: model.dark,
    onChange: (ev) => app.send({ type: "setDark", value: ev.target.checked }),
});
```

---

### `list`

Scrollable listbox or native dropdown combo selector.

- **Imperative:** `gui.list(options?)`
- **Declarative:** `h.list(props?)`

**Props (in addition to `CommonProps`):**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `items` | `string[]` | `1..N` (`REMOVEITEM` + indexed) | Array of item labels (1-based in IUP). |
| `dropdown` | `boolean` | `DROPDOWN` | Render as a compact dropdown menu (`true`) instead of a listbox (`false`). |
| `multiple` | `boolean` | `MULTIPLE` | Allow multi-selection in listbox mode (`value` becomes a `"+-+"` mask string). |
| `value` | `string` | `VALUE` | 1-based selected index as a string (e.g. `"1"`), or `"+-+"` mask when `multiple: true`. |

**Events:**
- `onChange` (`VALUECHANGED_CB`) — Fires when selection changes (`ev.target.value`).
- `onSelect` (`ACTION`) — Receives `ev.index` (1-based) and `ev.selected` (`boolean`).
- `onDblClick` (`DBLCLICK_CB`) — Receives `ev.index` (1-based).
- `onKey` (`K_ANY`)

```js
h.list({
    dropdown: true,
    items: ["Light", "Dark", "System"],
    value: "3",
    onChange: (ev) => console.log("selected 1-based index:", ev.target.value),
});
```

---

### `progress`

Determinate or indeterminate (marquee) progress bar.

- **Imperative:** `gui.progress(options?)`
- **Declarative:** `h.progress(props?)`

**Props (in addition to `CommonProps`):**
- `min` (`number` → `MIN`): Lower bound (default `0`).
- `max` (`number` → `MAX`): Upper bound (default `1`).
- `value` (`number | string` → `VALUE`): Current progress value.
- `marquee` (`boolean` → `MARQUEE`): Indeterminate busy animation.

```js
h.progress({ min: 0, max: 100, value: model.percent, expand: "horizontal" });
```

---

### `slider`

Numeric range slider (`IupVal`).

- **Imperative:** `gui.slider(options?)`
- **Declarative:** `h.slider(props?)`

**Props (in addition to `CommonProps`):**
- `orientation` (`OrientationValue` → `ORIENTATION`): `"horizontal"` (default) or `"vertical"` (set at creation time).
- `min` (`number` → `MIN`): Minimum value (default `0`).
- `max` (`number` → `MAX`): Maximum value (default `1`).
- `step` (`number` → `STEP`): Keyboard/wheel step increment.
- `value` (`number | string` → `VALUE`): Current value (reads back as string; convert with `Number(ev.target.value)`).

**Events:**
- `onChange` (`VALUECHANGED_CB`) — Fires continuously as the thumb moves.
- `onKey` (`K_ANY`)

```js
h.slider({
    min: 0,
    max: 100,
    value: model.volume,
    expand: "horizontal",
    onChange: (ev) => app.send({ type: "volume", value: Number(ev.target.value) }),
});
```

---

### `separator`

Thin visual divider line inside a `vbox` or `hbox` (not for menus — use [`menuSeparator`](#menuseparator) inside menus).

- **Imperative:** `gui.separator()`
- **Declarative:** `h.separator()`

---

## Menus & Predefined System Dialogs

### `menu`

Top-level menu bar (attached to a `dialog`'s `menu` prop) or submenu/context popup list.

- **Imperative:** `gui.menu(children?)`
- **Declarative:** `h.menu(children?)`

### `submenu`

Named pull-down entry inside a `menu` whose child is another `menu`.

- **Imperative:** `gui.submenu(title, child?)`
- **Declarative:** `h.submenu(title, child?, props?)`

### `item`

Clickable entry inside a `menu`.

- **Imperative:** `gui.item(title, options?)`
- **Declarative:** `h.item(title, props?)` or `h.item(props)`

**Props:**
- `text` / `title` (`TITLE`): Menu item label.
- `active` (`boolean` → `ACTIVE`): Enabled/disabled.
- `checked` (`boolean` → `VALUE` `"ON"`/`"OFF"`): Checkmark state.

**Events:**
- `onClick` (`ACTION`)

### `menuSeparator`

Horizontal divider line inside a `menu`.

- **Imperative:** `gui.menuSeparator()`
- **Declarative:** `h.menuSeparator()`

```js
const appMenu = h.menu([
    h.submenu("File", h.menu([
        h.item("New", { onClick: () => app.send({ type: "new" }) }),
        h.menuSeparator(),
        h.item("Quit", { onClick: () => app.quit(0) }),
    ])),
]);

h.dialog({ title: "Editor", menu: appMenu }, [/* ... */]);
```

---

### `fileDialog`

Native OS Open File / Save File / Pick Directory modal dialog.

- **Imperative:** `gui.fileDialog(options?)` (show with `.popup()`, then read `.value` and `.get("STATUS")`, then `.destroy()`)

**Props:**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `type` | `DialogTypeValue` | `DIALOGTYPE` | `"open"` (default), `"save"`, or `"dir"`. |
| `title` | `string` | `TITLE` | Dialog window caption. |
| `directory` | `string` | `DIRECTORY` | Initial directory path. |
| `filter` | `string` | `FILTER` | Glob filter, e.g. `"*.json;*.txt"`. |
| `multiple` | `boolean` | `MULTIPLEFILES` | Allow picking multiple files in `"open"` mode. |

```js
const dlg = gui.fileDialog({ type: "open", title: "Open JSON", filter: "*.json" });
dlg.popup();
if (dlg.get("STATUS") !== "-1") {
    console.log("Chosen path:", dlg.value);
}
dlg.destroy();
```

---

### `messageDialog`

Native OS alert / confirmation modal dialog.

- **Imperative:** `gui.messageDialog(options?)` (show with `.popup()`, then read `.get("BUTTONRESPONSE")`, then `.destroy()`)

**Props:**

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `type` | `MessageTypeValue` | `DIALOGTYPE` | `"info"` (default), `"error"`, `"warning"`, or `"question"`. |
| `buttons` | `MessageButtonsValue` | `BUTTONS` | `"ok"` (default), `"okCancel"`, `"retryCancel"`, `"yesNo"`, or `"yesNoCancel"`. |
| `title` | `string` | `TITLE` | Alert title. |
| `message` / `value` | `string` | `VALUE` | Body message text. |

`dlg.get("BUTTONRESPONSE")` returns `"1"`, `"2"`, or `"3"` corresponding to the clicked button.

```js
const dlg = gui.messageDialog({
    type: "question",
    buttons: "yesNo",
    title: "Confirm",
    message: "Delete all completed tasks?",
});
dlg.popup();
const confirmed = dlg.get("BUTTONRESPONSE") === "1";
dlg.destroy();
```

---

## Non-Visual

### `timer`

Native IUP repeating timer integrated with the GUI event loop (starts running automatically).

- **Imperative:** `gui.timer(milliseconds, handler?)`

**Properties & Events:**
- `run` (`boolean` → `RUN`): Start (`true`) or pause (`false`) the timer.
- `onTick` / `.on("tick", handler)` (`ACTION_CB`): Fires every `milliseconds`.

> For most apps, standard JS `setTimeout` / `setInterval` also work seamlessly alongside `gui.run()` via `onde:loop`.

```js
const t = gui.timer(1000, () => console.log("tick"));
// Later:
t.run = false;
t.destroy();
```

---

## Raw IUP Escape Hatch

Every `GuiElement` supports `el.set(attr, value)` and `el.get(attr)` for any native IUP attribute not covered by the typed property whitelist (for example `BGCOLOR`, `FGCOLOR`, `PADDING`, `CANFOCUS`, `DROPFILESTARGET`). See the [IUP 4.1.0 reference](https://github.com/gen2brain/iup-go) for raw attribute names.

*(Planned next: `gui.canvas` / `h.canvas` over `IupCanvas` + `IupDraw*` for 2D vector drawing & RGBA pixel blitting, plus a high-level state-driven self-drawn widget layer.)*
