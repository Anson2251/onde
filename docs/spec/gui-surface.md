# `@onde/gui-iup` Canvas, CSS Subset & `surface` Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0018](../adr/0018-gui-canvas-and-surface.md), [ADR-0017](../adr/0017-gui-plugin.md), [GUI Surface Plan](../plans/gui-surface-plan.md), [GUI Surface Reference](../reference/gui/surface.md), [GUI Plugin Specification](gui-plugin.md)

---

## 1. Scope & Terminology

This document normatively specifies the C shim extensions, JavaScript APIs, `Onde-CSS-1` grammar and cascade, live OS theme tokens (`gui.theme`), reactive CSS-in-JS `Proxy` semantics, and rendering pipeline for `@onde/gui-iup` (`packages/gui-iup/`):

1. **`gui.canvas` / `h.canvas`** — 2D vector & pixel drawing surface over `IupCanvas` and `IupDraw*`.
2. **`gui.theme` & `gui.styleSheet`** — live `--sys-*` OS theme variables and the `Onde-CSS-1` stylesheet subset.
3. **`gui.surface` / `h.surface`** — reactive CSS-styled, state-driven self-drawn leaf control over `gui.canvas`.

The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are interpreted as in RFC 2119.

### Coordinate System & Units

- All coordinates `(x, y)` and dimensions `(w, h)` in JS APIs and CSS properties are in **logical points (DIPs / CSS pixels)** with origin `(0, 0)` at top-left, `+x` right, `+y` down. Backing pixel scale (e.g., 2× Retina) is handled by IUP's draw backend.
- Angles in `DrawContext.rotate`, `DrawContext.arc`, and CSS `linear-gradient()` are in **degrees**. In CSS `linear-gradient()`, `0deg` points up (`to top`) and increases clockwise (`90deg` = `to right`, `180deg` = `to bottom`); `lib/canvas.js` converts to IUP's angle convention via `iupAngle = 90 - cssAngleDeg`.

---

## 2. Native C Shim Extensions (`shim/gui_shim.h`, `shim/gui_shim.c`)

### 2.1 Callback Kinds & Modifier Packing

`GuiDispatch` carries four `int32_t` payload slots (`arg1..arg4`; callback kinds `0..9` pass `0` for `arg3`/`arg4`):

| `GuiCallbackKind` | Value | IUP Signature | Queue Payload Mapping |
| --- | --- | --- | --- |
| `GUI_CB_BUTTON` | `10` | `int (Ihandle*, int btn, int pressed, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = (btn & 0xFF) \| ((pressed ? 1 : 0) << 8)`, `arg4 = gui_pack_status(status)` |
| `GUI_CB_MOTION` | `11` | `int (Ihandle*, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = gui_pack_status(status)`, `arg4 = 0` |
| `GUI_CB_WHEEL` | `12` | `int (Ihandle*, float delta, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = (int32_t)(delta * 1000.0f)`, `arg4 = gui_pack_status(status) \| (precise ? GUI_MOD_PRECISE : 0)` |

`APPEARANCECHANGED_CB` on `dialog` (and `popover`) reuses `GUI_CB_INT` (`2`), delivering `arg1 = dark ? 1 : 0`.

`gui_pack_status(const char* s)` MUST return `0` if `!s || strlen(s) < 8`; otherwise it packs:

| Bit | Constant | IUP Predicate |
| --- | --- | --- |
| `1 << 0` .. `1 << 3` | `GUI_MOD_SHIFT`, `GUI_MOD_CTRL`, `GUI_MOD_ALT`, `GUI_MOD_META` | `iup_isshift`, `iup_iscontrol`, `iup_isalt`, `iup_issys` |
| `1 << 4` .. `1 << 7` | `GUI_MOD_DOUBLE`, `GUI_MOD_BTN1`, `GUI_MOD_BTN2`, `GUI_MOD_BTN3` | `iup_isdouble`, `iup_isbutton1`, `iup_isbutton2`, `iup_isbutton3` |
| `1 << 8` | `GUI_MOD_PRECISE` | `GUI_CB_WHEEL` only: platform reported high-precision pixel deltas (e.g. Cocoa `hasPreciseScrollingDeltas` via transient `_ONDE_WHEEL_PRECISE`) |

### 2.2 Motion, Wheel & Scroll Coalescing

When enqueuing into the ring buffer and `g_pending_count > 0`, `gui_enqueue` MUST inspect `(g_tail + GUI_QUEUE_CAP - 1) % GUI_QUEUE_CAP`. If `!last->dropped && last->target == target && strcmp(last->callback, callback) == 0`:

- **`MOTION_CB`:** overwrite `arg1..arg4` and `queued_at` in place without advancing `g_tail` or re-signaling.
- **`WHEEL_CB`:** if `last->arg4 == arg4` (same modifiers and `GUI_MOD_PRECISE` flag), add `arg3` to `last->arg3` with saturating `int32_t` arithmetic and update `arg1`, `arg2`, and `queued_at` in place.
- **`SCROLL_CB`:** if `last->arg1 == arg1` (same scrollbar `op`), overwrite `arg2`, `arg3`, and `queued_at` in place.

All other callbacks MUST NOT be coalesced.

### 2.3 C Draw Helpers

Exported with `ONDE_GUI_EXPORT`:

```c
ONDE_GUI_EXPORT void gui_draw_linear_gradient_stops(
    void* ih, int32_t x1, int32_t y1, int32_t x2, int32_t y2, double angle,
    const char* packed_colors, const float* offsets, int32_t count);
ONDE_GUI_EXPORT void gui_draw_radial_gradient_stops(
    void* ih, int32_t cx, int32_t cy, int32_t radius,
    const char* packed_colors, const float* offsets, int32_t count);
ONDE_GUI_EXPORT void gui_draw_rgba(
    void* ih, int32_t x, int32_t y, int32_t w, int32_t h,
    const uint8_t* pixels, int32_t img_w, int32_t img_h);
ONDE_GUI_EXPORT void gui_draw_rgba_premultiplied(
    void* ih, int32_t x, int32_t y, int32_t w, int32_t h,
    const uint8_t* pixels, int32_t img_w, int32_t img_h);
```

- Gradient helpers split `\n`-delimited `"R G B"` / `"R G B A"` strings into a 1024-byte stack scratch buffer (`GUI_MAX_GRADIENT_STOPS = 32`); they MUST return without drawing if `count < 2` (or `radius <= 0` for radial).
- `gui_draw_rgba` (straight-alpha) and `gui_draw_rgba_premultiplied` (premultiplied-alpha) MUST return without drawing if `w <= 0 || h <= 0 || img_w <= 0 || img_h <= 0`. On macOS Cocoa they SHOULD draw directly from the caller's pointer via CoreGraphics (`CGDataProviderCreateWithData` + `CGImageCreate` + `CGContextDrawImage`) against the active `_IUP_DRAW_DC` context without allocating a temporary `IupImageRGBA` or `NSBitmapImageRep` pixel copy; other backends fall back to a temporary `IupImageRGBA` bound to `"__ONDE_GUI_RGBA_SCRATCH__"` (un-premultiplying first only if needed) and release it before returning.

---

## 3. `gui.canvas` & `DrawContext` (`lib/canvas.js`)

### 3.1 Constructor, Options & Event Payloads

- **Imperative:** `gui.canvas(options?) -> CanvasElement` (`BORDER="NO"`, `EXPAND="NO"`, `CANFOCUS="NO"` by default before applying `CommonProps`).
- **Declarative:** `h.canvas(props?) -> VNode`.

| Option / Prop | Type | Default | Semantics |
| --- | --- | --- | --- |
| `border` | `boolean` | `false` | Native canvas border (`BORDER`). |
| `transparent` | `boolean` | `false` | Sets `_ONDE_TRANSPARENT="YES"` for universal per-pixel alpha compositing over parent widgets (always `true` on `surface`). |
| `canFocus` | `boolean` | `false` | Keyboard focus acceptance (`CANFOCUS`). |
| `cursor` | `string` | `"default"` | CSS or IUP cursor keyword mapped via `mapCursor()`. |
| `onDraw` | `(g: DrawContext, ev: CanvasDrawEvent) => void` | `null` | Runs on native `ACTION` and coalesced `redraw()` / `paintNow()`. |
| `onPointerDown` / `onPointerUp` / `onButton` | `(ev: CanvasPointerEvent) => void` | `null` | Routed from `BUTTON_CB`; `onButton` fires on both press and release. |
| `onPointerMove` | `(ev) => void` | — | Fires on `MOTION_CB`. |
| `onPointerEnter` / `onPointerLeave` | `(ev: GuiEvent) => void` | — | Fires on `ENTERWINDOW_CB` / `LEAVEWINDOW_CB`. |
| `onWheel` | `(ev: CanvasWheelEvent) => void` | — | Fires on `WHEEL_CB` (`delta = arg3 / 1000`). |
| `onResize` / `onFocus` / `onBlur` / `onKey` / `onMap` | `(ev: GuiEvent) => void` | — | Fires on `RESIZE_CB`, `GETFOCUS_CB`, `KILLFOCUS_CB`, `K_ANY`, `MAP_CB`. |

**Event Payloads (`lib/events.js`):**
- `CanvasDrawEvent`: `{ target, width, height }`.
- `BUTTON_CB`: `GuiEvent` + `{ x, y, button, pressed, doubleClick, shift, ctrl, alt, meta, buttons }` (`button`: ASCII `'1'..'5'` decoded to `1..5`; `buttons`: bitmask `1 | 2 | 4`).
- `MOTION_CB`: `GuiEvent` + `{ x, y, shift, ctrl, alt, meta, doubleClick, buttons }` (no `button`/`pressed`).
- `WHEEL_CB`: `GuiEvent` + `{ x, y, delta, precise, shift, ctrl, alt, meta, doubleClick, buttons }` (`precise` is `true` when `GUI_MOD_PRECISE` is set, indicating `delta` is already in logical points/pixels).

### 3.2 Paint Lifecycle, `redraw()` & Universal `_ONDE_TRANSPARENT` Contract

- `canvas.redraw()` sets a per-canvas `dirty` flag and schedules a single `queueMicrotask` calling `paintNow()`. Multiple calls per turn MUST coalesce into at most one paint pass. Native `ACTION` invokes `paintNow()` directly and clears `dirty`.
- `paintNow()` MUST call `IupDrawBegin(handle)` **before** querying `IupDrawGetSize(handle)` (required so backends such as Cocoa have an active draw context), skip `onDraw` if `width <= 0 || height <= 0`, and ALWAYS call `IupDrawEnd(handle)` in `finally`:

```js
symbols.IupDrawBegin(handle);
try {
    const { width, height } = queryCanvasSize(handle);
    if (width <= 0 || height <= 0) return;
    drawHandler(new DrawContext(handle, width, height), { target: el, width, height });
} finally {
    symbols.IupDrawEnd(handle);
}
```

- **Universal `_ONDE_TRANSPARENT` contract:** When `_ONDE_TRANSPARENT="YES"` is set on a canvas, the backend MUST clear the backing buffer to transparent (or seed from parent background on Win32) at `IupDrawBegin` and alpha-composite over parent widgets on present—zero `process.platform` branching in JS. Implemented on macOS Cocoa (`scripts/build.sh` Patch 4: `CGContextClearRect` + `NSCompositingOperationSourceOver`); Linux GTK (`CAIRO_OPERATOR_CLEAR` + `CAIRO_OPERATOR_OVER`) and Windows Win32 (`DrawThemeParentBackground`/`WM_PRINTCLIENT`) follow the same attribute contract.

### 3.3 `DrawContext` (`g`) & `CanvasElement` API

`CanvasElement` exposes methods `redraw()`, `paintNow()`, `measureText(text, font?)`, and reactive accessors `onDraw`, `onPointerDown`, `onPointerUp`, `onButton`, `canFocus`, `cursor`.

`DrawContext` exposes readonly `width`, `height`, mutable state `fillStyle` (`"#000000"`), `strokeStyle` (`"#000000"`), `lineWidth` (`1`, rounded & clamped `>= 1`), `lineStyle` (`"solid" | "dashed" | "dotted"`), `font` (`null`), `textAlign` (`"left" | "center" | "right"`), and methods:

| Category | Methods & Normative Semantics |
| --- | --- |
| Clear & state | `clearParent()`, `clear(color)`, `save()`, `restore()`, `saveLayer(opacity)` (`round(clamp(opacity, 0, 1) * 255)`) |
| Transforms & clip | `translate(tx, ty)`, `scale(sx, sy)`, `rotate(deg)`, `resetTransform()`, `clipRect(x, y, w, h)`, `clipRoundRect(x, y, w, h, r)`, `resetClip()` — rect APIs convert `(x, y, w, h)` to inclusive IUP `(x, y, x + w - 1, y + h - 1)` |
| Shapes | `line(x1, y1, x2, y2)`, `fillRect`, `strokeRect`, `fillRoundRect`, `strokeRoundRect`, `fillEllipse`, `strokeEllipse`, `arc(x, y, w, h, startDeg, endDeg, fill = false)`, `focusRect(x, y, w, h)` |
| Gradients | `linearGradient(x, y, w, h, cssAngleDeg, stops)`, `radialGradient(cx, cy, radius, stops)` (up to 32 `{ offset, color }` stops) |
| SVG paths | `fillSvgPath(d, opts?)`, `strokeSvgPath(d, opts?)` — `opts: { x = 0, y = 0, size, width, height, viewBox = 24, rule = "nonzero" | "evenodd" }`. Parsed `IupDrawPath` handles MUST be cached in a bounded LRU map (`SVG_CACHE_MAX = 256`) destroyed on `teardownHooks`. |
| Text & pixels | `fillText(text, x, y, w = -1, h = -1)`, `measureText(text, font?)`, `textMetrics(font?)`, `blitRGBA(pixels, x, y, w, h, imgW = w, imgH = h, options?)` (`options.premultiplied = false` routes to `gui_draw_rgba_premultiplied` when `true`) — MUST throw `TypeError` if `!(pixels instanceof Uint8Array)` and `RangeError` if `pixels.byteLength < imgW * imgH * 4`. |

---

## 4. CSS Subset (`Onde-CSS-1`, `lib/css.js`)

### 4.1 Stylesheet Grammar (`gui.styleSheet(cssText)`)

CSS rules apply **strictly to `surface` widgets** (never native OS controls). `styleSheet(cssText)` throws `TypeError` for non-string input and returns a frozen `{ __isStyleSheet: true, rootVars, darkRootVars, lightRootVars, rules }`:

```text
stylesheet       := (whitespace | comment | rule | media_rule)* ;
comment          := "/*" .*? "*/" ;
media_rule       := "@media" "(" "prefers-color-scheme" ":" ("dark" | "light") ")"
                    "{" (whitespace | comment | rule)* "}" ;
rule             := selector_list "{" declaration_list "}" ;
selector_list    := selector ("," selector)* ;
selector         := ":root" | type_part? id_part? class_part* pseudo_part* ;
                    (* at least one of type_part, id_part, or class_part MUST be present *)
type_part        := "surface" ;
id_part          := "#" ident ;
class_part       := "." ident ;
pseudo_part      := ":" ("hover" | "active" | "checked" | "focus" | "disabled") ;
declaration_list := (declaration (";" declaration)* ";"?)? ;
declaration      := ("--" custom_ident | ident) ":" value ;
```

**Error recovery:** Unknown properties, unknown at-rules (skipped by balanced `{ ... }` or `;`), and unsupported selectors (whitespace, `>`, `+`, `~`, `[`, `]`, `*`, or non-`surface` types) MUST be ignored without throwing; valid sibling selectors in a comma-separated list MUST still apply.

### 4.2 Value Syntax & Supported Properties

Property names accept camelCase or kebab-case (normalized to camelCase); custom properties (`--*`) preserve exact case.

- **Colors:** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(...)` / `rgba(...)` (comma or space + `/ alpha`), `currentColor`, raw IUP `"R G B"` / `"R G B A"`, `RgbaColor` objects, and 22 named colors (`transparent`, `black`, `white`, `red`, `green`, `blue`, `yellow`, `cyan`, `aqua`, `magenta`, `fuchsia`, `gray`, `grey`, `silver`, `orange`, `purple`, `pink`, `navy`, `teal`, `lime`, `maroon`, `olive`).
- **Gradients (`background` only):**
  - `linear-gradient([<angle>deg | to <side-or-corner>,] <color-stop>, <color-stop> [, ...])` (default `180deg`; keywords `to top`/`right`/`bottom`/`left` and 4 corners).
  - `radial-gradient(<color-stop>, <color-stop> [, ...])` — strictly stop-list syntax (shape/position prefixes are NOT accepted); rendered centered at `(w / 2, h / 2)` with radius `hypot(w / 2, h / 2)`.
  - Each `<color-stop>` is `<color> [<pct>%]`; omitted offsets default to `0%` (first), `100%` (last), and linearly interpolated intermediates.

| Property | Accepted Values | Default / Resolution Notes |
| --- | --- | --- |
| `background` | `<color> \| linear-gradient(...) \| radial-gradient(...) \| none` | Transparent. Whenever `background` is present in resolved declarations, it overrides `backgroundColor`. |
| `backgroundColor` | `<color>` | Transparent (solid fill; overridden whenever `background` is also set). |
| `color` | `<color>` | `var(--sys-fg)` (fallback `#000000`). Resolved first for `currentColor`. |
| `opacity` | `0..1` number or numeric string | `1` (clamped `[0, 1]`). |
| `border` / `borderWidth` / `borderStyle` / `borderColor` | `"none" \| "0"` or `"<w> <style> <color>"`; styles `none \| solid \| dashed \| dotted` | `0` / `"none"` / `currentColor` when width > 0. Setting `borderWidth > 0` promotes `"none"` to `"solid"`. |
| `borderRadius` | `number \| "<n>px" \| "<n>%" \| "pill"` | `0` (clamped at paint time to `min(w, h) / 2`). |
| `outline` / `outlineWidth` / `outlineStyle` / `outlineColor` | Same as `border*` | `0` / `"none"` / `null` (`outline` shorthand defaults color to `currentColor`; standalone `outlineWidth` without `outlineColor` leaves `color = null`). |
| `outlineOffset` | `number \| "<n>px"` | Parsed into `resolved.outline.offset` (default `2`); **not applied** during current focus-outline painting (see §7.3). |
| `padding` / `paddingTop\|Right\|Bottom\|Left` | `number`, 1–4 space-separated lengths, or array | `[0, 0, 0, 0]` |
| `width` / `height` / `minWidth` / `minHeight` | `number \| "<n>px" \| "auto"` | `null` (`"auto"`) / `0` |
| `fontFamily` / `fontSize` / `fontWeight` / `fontStyle` | Family (first before comma), size `>= 6`, `"normal" \| "bold" \| "bolder" \| 100..900` (`>= 600` = Bold), `"normal" \| "italic"` | `var(--sys-font-family)` / `var(--sys-font-size)` / `"normal"` / `"normal"` |
| `textAlign` / `flexDirection` / `justifyContent` / `alignItems` / `gap` | `left\|center\|right`; `row\|row-reverse\|column\|column-reverse`; `flex-start\|center\|flex-end\|space-between`; `flex-start\|center\|flex-end`; length | `"center"` / `"row"` / `"center"` / `"center"` / `6` |
| `cursor` | `"default" \| "pointer" \| "text" \| "move" \| "crosshair" \| "not-allowed"` (or IUP names `arrow`/`hand`/`ibeam`/`cross`/`no`) | `"default"` → `"ARROW"` (`pointer`→`HAND`, `text`→`IBEAM`, `move`→`MOVE`, `crosshair`→`CROSS`, `not-allowed`→`NO`) |

### 4.3 `var()` Resolution & Cascade

1. **Variable lookup priority (highest → lowest):** element's resolved `--*` custom properties → `gui.theme.setVars()` overrides → active `:root` in per-surface `styleSheet` (`@media` beats base `:root`) → active `:root` in global `gui.theme.use()` sheets (latest wins) → built-in `--sys-*` tokens.
2. `var(--name)` / `var(--name, fallback)` expands recursively with balanced-parenthesis fallback parsing and a per-chain `visited` cycle guard (cycles fall back to `fallback` or `""`), running **before** shorthand/color/gradient parsing.
3. **Origin layers (lowest → highest):** global `gui.theme` sheets (registration order) → per-surface `styleSheet` → per-surface `style` layers (left → right).
4. **Rule ordering within each stylesheet:** Matching rules (active `@media`, matching `#id` against `surface.name`, all `.class` tokens in `className`, all pseudo-classes active) sort by `(pseudoRank, idCount, classCount, typeCount, pseudoCount, sourceOrder)` where `pseudoRank` is `0` base, `1` `:checked`, `2` `:hover`, `3` `:checked:hover`, `4` `:active`, `5` `:focus`, `6` `:disabled`. JS `style` objects apply base declarations then matching `:pseudo` sub-objects sorted by `(pseudoRank, pseudoCount)`.

---

## 5. System Theme (`gui.theme`, `lib/theme.js`)

Built-in `--sys-*` tokens read IUP globals on initialization (`open()`) and on `refresh()`:

| Token | IUP Global / Derivation | Light / Dark Fallback |
| --- | --- | --- |
| `--sys-bg`, `--sys-fg` | `DLGBGCOLOR`, `DLGFGCOLOR` | `#f0f0f0`/`#202020`, `#000000`/`#ffffff` |
| `--sys-surface`, `--sys-surface-fg` | `TXTBGCOLOR`, `TXTFGCOLOR` | `#ffffff`/`#2d2d2d`, `#000000`/`#ffffff` |
| `--sys-accent`, `--sys-selection`, `--sys-link`, `--sys-danger` | `ACCENTCOLOR`, `TXTHLCOLOR`, `LINKFGCOLOR`, `ERRORCOLOR` | `#007aff`/`#0a84ff`, `#b3d7ff`/`#3f638b`, `#0068da`/`#419cff`, `#ff3b30`/`#ff453a` |
| `--sys-font-family`, `--sys-font-size`, `--sys-radius` | `DEFAULTFONTFACE`, `DEFAULTFONTSIZE + "px"`, constant `"6px"` | `"Helvetica"`, `"13px"`, `"6px"` |
| `--sys-accent-fg` | Relative luminance > `0.179` ? `#000000` : `#ffffff` | derived |
| `--sys-accent-hover`, `--sys-accent-active` | `shadeColor(--sys-accent, isDark ? +0.10/+0.18 : -0.10/-0.18)` | derived |
| `--sys-muted-fg` | `mixColors(--sys-fg, --sys-bg, 0.40)` | derived |
| `--sys-border`, `--sys-border-strong`, `--sys-hover-bg`, `--sys-active-bg`, `--sys-focus-ring` | `withAlpha(--sys-fg, ...)` (dark/light: `0.22/0.16`, `0.36/0.28`, `0.10/0.07`, `0.16/0.13`) and `withAlpha(--sys-accent, 0.50)` | derived |

**Singleton API:**
- `isDark: boolean` (`DARKMODE === "YES"`), `appearance: "system" | "light" | "dark"` (setter validates enum, calls **`IupStoreGlobal("APPEARANCE", mode.toUpperCase())`**, refreshes tokens, and schedules a microtask notification).
- `getVar(name)`, `setVars(record)` (keys MUST start with `"--"`, `null`/`undefined` deletes), `clearVars()`, `use(sheet) -> unsub` (moves re-registered sheet to highest priority), `unuse(sheet)`, `addCss(cssText) -> unsub`, `addCssFile(filePath) -> unsub` (reads UTF-8 via `node:fs`), `onChange(fn) -> unsub`, `refresh()`.
- Registered via `addAppearanceHook` to auto-refresh on `APPEARANCECHANGED_CB` and via `addTeardownHook` to reset `initialized` and clear `surfaceSubscribers` on `gui.close()`.

---

## 6. Reactive CSS-in-JS `Proxy` (`lib/css.js`)

- **Owned `surface.style`:** Plain JS style objects or inline CSS strings passed to `surface` are deep-cloned (normalizing non-`--` keys to camelCase and `:pseudo` keys to lowercase) and wrapped in a deep `Proxy`. Writing a changed property (including nested `style[":hover"].background`) or deleting a property schedules a single `queueMicrotask` invalidation; `Object.is` no-ops MUST NOT notify.
- **Shared `gui.reactiveStyle(initial = {})`:** Tagged with `REACTIVE_STYLE_SYM`. Passing a `reactiveStyle` (directly or inside a `style` array) subscribes the surface without cloning; mutations fan out in one coalesced microtask to all subscribed surfaces. Surfaces MUST unsubscribe on `style` replacement and on `destroy()`.
- **Accepted `style` inputs:** plain object, `reactiveStyle`, inline CSS string, array of any of those (falsy entries skipped), or `null`/`undefined` (resets to `{}`).

---

## 7. `gui.surface` / `h.surface` Widget (`lib/surface.js`)

### 7.1 Constructors & Reactive Properties

`gui.surface(textOrOptions?, options?)` / `h.surface(textOrProps?, props?)` creates a `canvas` (`kind = "surface"`) with `transparent = true`, `border = false`, and `canFocus = true` (default).

Reactive properties on `SurfaceElement`: `name` (syncs IUP `NAME` for `#name` selectors), `text`, `icon` (`string` SVG path with default `viewBox = 24, size = 16`, `{ svg, viewBox?, size?, color? }`, `{ rgba, width, height, size? }`, or `null`), `style`, `className`, `styleSheet`, `checkable`, `checked`, `disabled`, readonly `state` snapshot, `onClick`, `onChange`, `onPaint`, `onPointerDown`, `onPointerUp`, `onPointerMove`, `onWheel`, `onKey`.

- `onClick` receives `{ target, x, y, button, shift, ctrl, alt, meta }` (`x = 0, y = 0, button = 1` on keyboard activation).
- `onChange` receives `{ target, checked: nextChecked }`.
- `onPaint(g, info)` receives `{ target, width, height, contentRect, state, style, theme }`.

### 7.2 Interaction State Machine

| Event | Condition | Transition & Action |
| --- | --- | --- |
| `ENTERWINDOW_CB` / `LEAVEWINDOW_CB` | always | `hover = true` / `false`; redraw |
| `BUTTON_CB` (btn 1, pressed) | `!disabled` | `active = true`; redraw |
| `BUTTON_CB` (btn 1, released) | `active` | `active = false`; if `!disabled` and `x >= 0 && y >= 0` within last painted bounds: activate (if `checkable`, toggle `checked` unless `_mvu`, fire `onChange`; fire `onClick`); redraw |
| `GETFOCUS_CB` / `KILLFOCUS_CB` | `canFocus` / always | `focused = true` / `focused = false, active = false`; redraw |
| `K_ANY` (`Space` `32` or `Enter` `13`) | `focused && !disabled` | Same activation as pointer release; redraw |

In MVU mode (`h.surface` sets `_mvu: true`), `checkable` surfaces fire `onChange({ target, checked: !current })` without mutating internal `checked` so the next MVU render commits authoritative state.

### 7.3 Paint Pipeline (Back → Front)

1. Backing buffer is already transparent via `_ONDE_TRANSPARENT`.
2. If `resolved.opacity < 1`, call `g.saveLayer(resolved.opacity)`.
3. **Background:** Compute `radius = parseRadius(borderRadiusRaw, w, h)`. For gradients, `save()` → `clipRoundRect`/`clipRect` → `linearGradient`/`radialGradient` → `restore()`. For solid colors with `a > 0`, `fillRoundRect`/`fillRect`.
4. **Border:** If `bw > 0 && style !== "none" && color.a > 0`, inset by `Math.floor(bw / 2)` and draw `strokeRoundRect` (`max(0, radius - inset)`) or `strokeRect`.
5. **Content (icon + text):** Inset `(0, 0, w, h)` by `padding + bw` to form `contentRect`. Lay out icon and text along `flexDirection` + `gap` (when both present) using `justifyContent` and `alignItems` (`textAlign` overrides horizontal placement when text-only). Paint SVG/RGBA icon and text.
6. **Custom hook:** Invoke `onPaint(g, info)` if set.
7. **Focus outline:** If `focused && !disabled`: if `outline.style !== "none" && outline.width > 0 && outline.color?.a > 0`, stroke rounded/plain rect inset by `Math.max(1, Math.floor(outline.width / 2))` (`outline.offset` is currently not applied); else if `!resolved.hasExplicitFocusRule`, draw `g.focusRect(1, 1, max(1, w - 2), max(1, h - 2))`.
8. If `resolved.opacity < 1`, call `g.restore()`.

### 7.4 Auto-Sizing & MVU Diffing

- When neither `size`/`rastersize` nor explicit CSS `width`/`height` is given, `updateSizing()` measures text via `IupDrawGetTextSize` once mapped (or estimates `ceil(len * fontSize * 0.62 * boldBoost)` × `ceil(fontSize * 1.35)` with `boldBoost = 1.07` before mapping), combines with icon + `gap` along `flexDirection`, adds `padding + 2 * borderWidth + 2`, clamps to `minWidth`/`minHeight`, and writes `RASTERSIZE`. On `MAP_CB` (or first paint), it re-measures and calls `IupRefresh(dlg)` if dimensions changed.
- `patchProps` in `lib/declarative.js` structurally compares `style` (preserving `reactiveStyle` identity) and `icon` before mutating the surface.

---

## 8. Security & Permissions

- Inherits `--allow-ffi` and plugin-directory `--allow-fs-read` requirements from [gui-plugin.md](gui-plugin.md).
- `gui.theme.addCssFile(filePath)` reads `filePath` synchronously via `fs.readFileSync`; under `--permission`, callers MUST additionally grant `--allow-fs-read` covering `filePath`.
- `DrawContext.blitRGBA` MUST bounds-check `pixels.byteLength >= imgW * imgH * 4` before passing the pointer across FFI to `gui_draw_rgba`.

---

## 9. Verification & Conformance

Conformance is enforced by `./packages/gui-iup/test/run.sh`, specifically:

```sh
target/release/onde packages/gui-iup/test/css.test.js      # Onde-CSS-1 grammar, colors, gradients, var() cycles, reactive Proxy & reactiveStyle
target/release/onde packages/gui-iup/test/surface.test.js  # canvas lifecycle, DrawContext, blitRGBA, gui.theme, addCssFile, surface & h.surface MVU
```
