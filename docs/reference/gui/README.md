# `@onde/gui-iup` Reference

Complete reference for all **51 widgets** in **`@onde/gui-iup`**, organized by category to mirror
the 7 tabs in [examples/gui-gallery/](../../../examples/gui-gallery/README.md). `htmlview` is an
optional LiteHTML-backed widget.

> **New to `@onde/gui-iup`?** Start with the step-by-step
> [Getting Started with Native GUIs](../../guides/gui.md) tutorial.
> **Lifecycle, packaging & diagnostics:** [plugin.md](plugin.md) · **Normative specs:** [gui-plugin.md](../../spec/gui-plugin.md) · [gui-surface.md](../../spec/gui-surface.md) · **TypeScript types:** [packages/gui-iup/index.d.ts](../../../packages/gui-iup/index.d.ts)

---

## Category Index (All 51 Widgets)

| Category | Widgets | Page |
| --- | --- | --- |
| **1. Basics & Inputs** (7) | `label`, `button`, `text`, `toggle`, `radio`, `link`, `separator` | [basics.md](basics.md) |
| **2. Lists, Ranges & Dates** (6) | `list`, `progress`, `slider`, `dial`, `datePick`, `calendar` | [lists.md](lists.md) |
| **3. Structured Data** (2) | `table`, `tree` | [data.md](data.md) |
| **4. Colors** (3) | `colorBar`, `colorBrowser`, `backgroundBox` | [colors.md](colors.md) |
| **5. Layouts & Containers** (17) | `dialog`, `vbox`, `hbox`, `grid`, `zbox`, `multiBox`, `cbox`, `frame`, `scroll`, `expander`, `sbox`, `detachBox`, `popover`, `tabs`, `split`, `fill`, `space` | [layouts.md](layouts.md) |
| **6. Menus, Dialogs & System** (13) | `menu`, `submenu`, `item`, `menuSeparator`, `fileDialog`, `messageDialog`, `colorDialog`, `fontDialog`, `progressDialog`, `timer`, `clipboard`, `tray`, `notify` | [system.md](system.md) |
| **7. Canvas, Surface & CSS** (3) | `canvas`, `surface`, `htmlview`, plus `gui.theme`, `gui.styleSheet`, `gui.reactiveStyle` | [surface.md](surface.md) |

---

## Parameter Conventions (`h.*` vs. `gui.*`)

### Declarative (`h.*`) — 4 Rules + 3 Special Forms
1. **Multi-child containers:** `(props?, children[])` or `(children[])` — `h.dialog`, `h.vbox`, `h.hbox`, `h.grid`, `h.tabs`, `h.zbox`, `h.multiBox`, `h.cbox` *(plus `h.menu(children[])`, which takes only `children[]`)*.
2. **Single-child containers:** `(props?, child)` or `(child, props?)` — `h.frame`, `h.scroll`, `h.radio`, `h.expander`, `h.sbox`, `h.backgroundBox`, `h.detachBox`, `h.popover`.
3. **Text-first controls:** `(text, props?)` or `(props)` — `h.label`, `h.button`, `h.toggle`, `h.item`, `h.surface`, `h.htmlview` *(html string first)*.
4. **Props-only / leaf controls:** `(props?)` — `h.text`, `h.list`, `h.progress`, `h.slider`, `h.dial`, `h.datePick`, `h.calendar`, `h.table`, `h.tree`, `h.colorBar`, `h.colorBrowser`, `h.canvas`, `h.space` *(0-arg: `h.fill()`, `h.separator()`, `h.menuSeparator()`)*.
- **Three fixed-slot helpers:** `h.split(props, child1, child2)` *(pass `{}` or `null` if no props, or `h.split([child1, child2], props?)`)*, `h.submenu(title, menuChild, props?)`, `h.link(url, title?, props?)`.

### Imperative (`gui.*`)
- Multi-child containers take `(children[], options?)`; single-child containers take `(child?, options?)`; `gui.split(child1?, child2?, options?)`; `gui.dialog(options?)` takes `children` or `child` inside `options`.
- Text-first controls take `(text?, options?)`; props-only controls take `(options?)`.
- Every `GuiElement` implements **`[Symbol.dispose]()`** (calling `.destroy()`), so short-lived modals and utilities work cleanly with `using`.

### Conditional Children in `h.*`
`flattenChildren` skips **only** `null`, `undefined`, `true`, and `false`. It does **not** skip `0` or `""` — always write `items.length === 0 && h.label(...)` or `cond ? node : null`, never `items.length && node`.

**Key interactive siblings.** Unkeyed children are reconciled by position and widget kind. When a chip/badge/button can appear before a row of controls, give each control a stable `key`; otherwise a widget can be re-used or recreated during a native callback. Keep event-handler identities stable too (pass controller methods instead of new inline closures where possible) so the reconciler does not detach/re-attach a native callback on every render.

---

## Common Props & Properties (`CommonProps`)

Supported across visual widgets (both in `h.*` props, `gui.*` options, and live property getters/setters):

| Prop | Type | IUP Attribute | Description |
| --- | --- | --- | --- |
| `name` | `string` | `NAME` | Widget identifier (also matched by `#name` CSS selectors on `surface`). |
| `size` / `rastersize` | `string` | `RASTERSIZE` | Logical pixels `"WxH"`, `"Wx"`, or `"xH"`. |
| `minSize` / `maxSize` | `string` | `MINSIZE` / `MAXSIZE` | Minimum / maximum bounds `"WxH"`. |
| `expand` | `"no" \| "yes" \| "horizontal" \| "vertical" \| "horizontalFree" \| "verticalFree"` | `EXPAND` | How widget stretches inside parent container (`gui.Expand.*`). |
| `align` | `"left" \| "center" \| "right" \| "top" \| "bottom"` | `ALIGNMENT` | Content alignment (`gui.Align.*`). |
| `font` | `string` | `FONT` | Native font spec, e.g. `"Helvetica, Bold 14"`, `"Menlo, 12"`. |
| `fgColor` / `bgColor` | `string` | `FGCOLOR` / `BGCOLOR` | Foreground / background `"R G B"` (native IUP widgets). |
| `visible` | `boolean` | `VISIBLE` | Show or hide widget. |
| `active` | `boolean` | `ACTIVE` | Enable (`true`) or disable (`false`) user interaction. |
| `tip` | `string` | `TIP` | Hover tooltip text. |
| `tabTitle` | `string` | `TABTITLE` | Tab caption when direct child of `tabs`. |
| `cx` / `cy` | `number` | `CX` / `CY` | Absolute coordinates when direct child of `cbox`. |
| `key` | `string \| number` | *(VNode only)* | Reconciliation key for dynamic sibling lists in `h.*`. |
| `ref` | `{ current } \| (el) => void` | *(VNode only)* | Receives native `GuiElement` on mount and `null` on unmount. |
| `onKey` | `EventHandler` | `K_ANY` | Key press handler (`ev.key`). |

**Strict property checking vs. raw escape hatch:** Writing an unknown property on a `GuiElement` (e.g. `btn.expnd = "yes"`) or an invalid enum value throws `TypeError` immediately. Use `el.set("RAW_ATTR", val)` / `el.get("RAW_ATTR")` (and `setId`/`getId`/`setId2`/`getId2`) to access any raw IUP attribute directly.

### Programmatic focus

Every `GuiElement` has **`el.focus()`** and the module exports **`gui.focus(el)`**. They call
`IupSetFocus` and return the element. IUP only accepts elements that are mapped, active and visible,
and it applies the focus when the main loop regains control. After inserting a tab/page, re-apply
`VALUEPOS` and then call `focus()` on a later turn:

```js
function focusSoon(el) {
    setTimeout(() => el?.focus(), 40);
    setTimeout(() => el?.focus(), 180); // after AppKit maps the new page
}
```

---

## Unified Event Object Reference

Every event handler receives an event object `ev` with `{ target, callback, arg1, arg2, arg3, arg4 }` plus widget-specific decoded fields:

| Widget(s) | Event Prop | IUP Callback | Decoded `ev` Fields |
| --- | --- | --- | --- |
| `button`, `item`, `link` | `onClick` | `ACTION` | `ev.target` |
| `toggle` | `onChange` | `VALUECHANGED_CB` | `ev.target.checked` (`boolean`) |
| `toggle` | `onClick` | `ACTION` | `ev.checked` (`boolean`) |
| `text`, `slider`, `dial`, `datePick`, `calendar` | `onChange` | `VALUECHANGED_CB` | `ev.target.value` (`string`; wrap `Number(...)` for numeric widgets) |
| `list` | `onChange` | `VALUECHANGED_CB` | `ev.target.value` (1-based index string `"1"`, `"2"`, …) |
| `list` | `onSelect` | `ACTION` | `ev.index` (1-based `number`), `ev.selected` (`boolean`) |
| `list` | `onDblClick` | `DBLCLICK_CB` | `ev.index` (1-based `number`) |
| `tabs` | `onTabChange` | `TABCHANGEPOS_CB` | `ev.index` (0-based `number`), `ev.previousIndex` (`number`) |
| `tabs` | `onTabClose` | `TABCLOSE_CB` | `ev.pos` (0-based tab index; also mirrored as `ev.index`) |
| `tabs` | `onChange` | `VALUECHANGED_CB` | `ev.target` |
| `dialog` | `onClose` | `CLOSE_CB` | Return `false` to veto closing |
| `dialog`, `canvas` | `onResize` | `RESIZE_CB` | `ev.width`, `ev.height` (`number`) |
| `dialog` | `onAppearanceChange` | `APPEARANCECHANGED_CB` | `ev.dark` (`boolean`) |
| `dialog`, `popover` | `onShow` | `SHOW_CB` | `ev.state` (`number`) |
| `expander` | `onOpenClose` | `OPENCLOSE_CB` | `ev.open` (`boolean`) |
| `expander` | `onAction`, `onToggle` | `ACTION` | `ev.target` |
| `detachBox` | `onDetached`, `onRestored` | `DETACHED_CB`, `RESTORED_CB` | `ev.x`, `ev.y` (`number`) |
| `table` | `onClick`, `onSelect`, `onRightClick`, `onChange` | `CLICK_CB`, `ENTERITEM_CB`, `RIGHTCLICK_CB`, `VALUECHANGED_CB` | `ev.row`, `ev.col` (1-based `number`) |
| `table` | `onSort` | `SORT_CB` | `ev.col` (1-based `number`) |
| `tree` | `onSelect` | `SELECTION_CB` | `ev.nodeId` (`number`), `ev.selected` (`boolean`) |
| `tree` | `onToggleValue` | `TOGGLEVALUE_CB` | `ev.nodeId` (`number`), `ev.checked` (`boolean`) |
| `tree` | `onBranchOpen`, `onBranchClose`, `onExecuteLeaf`, `onExecuteBranch`, `onRename`, `onRightClick` | `BRANCHOPEN_CB`, …, `RIGHTCLICK_CB` | `ev.nodeId` (`number`); read title via `ev.target.getId("TITLE", ev.nodeId)` |
| `colorBar` | `onSelect`, `onSwitch` | `SELECT_CB`, `SWITCH_CB` | `ev.cell` (`number`), `ev.type` (`number`); read RGB via `ev.target.getId("CELL", ev.cell)` |
| `colorBar` | `onExtended` | `EXTENDED_CB` | `ev.cell` (`number`) |
| `colorBrowser` | `onChange` | `VALUECHANGED_CB` | `ev.target.rgb` (`"R G B"`), `ev.target.hsi` |
| `colorDialog` | `onChange` | `COLORUPDATE_CB` | `ev.target.value` (`"R G B"`), `ev.target.valueHex` |
| `progressDialog` | `onCancel` | `CANCEL_CB` | `ev.target` |
| `canvas` | `onDraw` | `ACTION` | Signature is `(g, ev)` where `ev = { target, width, height }` |
| `canvas`, `surface` | `onPointerDown`, `onPointerUp` | `BUTTON_CB` | `ev.x`, `ev.y`, `ev.button` (`1\|2\|3`), `ev.pressed`, `ev.doubleClick`, `ev.shift`, `ev.ctrl`, `ev.alt`, `ev.meta`, `ev.buttons` |
| `canvas` | `onButton` | `BUTTON_CB` | Same payload as `onPointerDown` / `onPointerUp` (fires for both press & release) |
| `canvas`, `surface` | `onPointerMove` | `MOTION_CB` | `ev.x`, `ev.y`, modifier flags (`shift`, `ctrl`, `alt`, `meta`, `buttons`) |
| `canvas`, `surface` | `onWheel` | `WHEEL_CB` | `ev.delta` (`number`), `ev.x`, `ev.y`, modifier flags |
| `canvas` | `onPointerEnter`, `onPointerLeave`, `onFocus`, `onBlur`, `onMap` | `ENTERWINDOW_CB`, `LEAVEWINDOW_CB`, `GETFOCUS_CB`, `KILLFOCUS_CB`, `MAP_CB` | `ev.target` *(managed internally on `surface` for `:hover`/`:focus`)* |
| `surface` | `onClick` | *(synthesized)* | `{ target, x, y, button, shift, ctrl, alt, meta }` |
| `surface` | `onChange` | *(synthesized)* | `{ target, checked }` (`boolean`) |
| `surface` | `onPaint` | *(paint hook)* | Signature is `(g, info)` where `info = { target, width, height, contentRect, state, style, theme }` |
| `timer` | `onTick` | `ACTION_CB` | `ev.target` *(passed as 2nd positional arg to `gui.timer(ms, handler)`, or set via `t.onTick = fn`)* |
| `tray` | `onClick` | `TRAYCLICK_CB` | `ev.button`, `ev.pressed` (`boolean`), `ev.doubleClick` (`boolean`) |
| `notify` | `onAction`, `onDismiss` | `NOTIFY_CB`, `DISMISS_CB` | `ev.actionIndex` (`number`) |
| All visual widgets | `onKey` | `K_ANY` | `ev.key` (`number` IUP key code) |

---

## Permissions (`--permission`)

- Loading `@onde/gui-iup` requires `--allow-ffi` and `--allow-fs-read=<project-dir>`.
- `gui.theme.addCssFile(path)` reads via `node:fs.readFileSync` and requires `--allow-fs-read=<css-path>`.
- Writing user data (e.g. `todos.json`) requires `--allow-fs-write=<data-dir>`.
