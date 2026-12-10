# `@onde/gui-iup` Canvas, CSS Subset & `surface` Specification

- **Version:** 0.1 (Draft)
- **Status:** Proposed (paired with [ADR-0018](adr/0018-gui-canvas-and-surface.md) and [gui-surface-plan.md](gui-surface-plan.md))
- **Applies to:** `@onde/gui-iup` (`packages/gui-iup/`)

---

## 1. Scope & Conventions

This document normatively specifies the binary shim extensions, JavaScript APIs, CSS subset
grammar, system theme variables, reactive style `Proxy` semantics, and rendering pipeline for:

1. **`gui.canvas` / `h.canvas`** — low-level 2D vector & pixel drawing surface over `IupCanvas` and `IupDraw*`.
2. **`gui.theme` & `gui.styleSheet`** — live OS theme tokens (`--sys-*`) and a focused CSS subset (`Onde-CSS-1`).
3. **`gui.surface` / `h.surface`** — reactive CSS-styled, state-driven leaf control built on `gui.canvas`.

### Coordinate System & Units

- All coordinates `(x, y)` and dimensions `(w, h)` in JS APIs and CSS properties are in **logical
  points (DIPs / CSS pixels)** with origin `(0, 0)` at the **top-left** of the canvas, `+x` right,
  `+y` down.
- Backing pixel scale (e.g., 2× on macOS Retina) is handled transparently by IUP's draw backend.
- Angles in `DrawContext` arc/rotation APIs and CSS `linear-gradient()` are in **degrees**.
  - In CSS `linear-gradient()`, `0deg` points **up (to top)** and increases **clockwise** (`90deg` = `to right`, `180deg` = `to bottom`, matching CSS Images Level 3).
  - Conversion to IUP's `IupDrawLinearGradientStops` angle convention is handled internally by `lib/canvas.js`.

---

## 2. Native C Shim ABI Contract

Extensions to `packages/gui-iup/shim/gui_shim.h` and `gui_shim.c`:

### 2.1 `GuiDispatch` & `GuiPending`

`GuiDispatch` is widened to carry 4 fixed-width `int32_t` arguments:

```c
typedef void (*GuiDispatch)(
    void* target,
    const char* callback,
    int32_t msg,
    int32_t arg1,
    int32_t arg2,
    int32_t arg3,
    int32_t arg4
);
```

All existing callback kinds (`0..9`) pass `0` for unused `arg3` / `arg4`.

### 2.2 New `GuiCallbackKind` Entries

| Enum | Value | IUP Signature | Queue Payload Mapping |
| --- | --- | --- | --- |
| `GUI_CB_BUTTON` | `10` | `int (Ihandle*, int btn, int pressed, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = (btn & 0xFF) \| ((pressed ? 1 : 0) << 8)`, `arg4 = gui_pack_status(status)` |
| `GUI_CB_MOTION` | `11` | `int (Ihandle*, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = gui_pack_status(status)`, `arg4 = 0` |
| `GUI_CB_WHEEL` | `12` | `int (Ihandle*, float delta, int x, int y, char* status)` | `arg1 = x`, `arg2 = y`, `arg3 = (int32_t)(delta * 1000.0f)`, `arg4 = gui_pack_status(status)` |

`APPEARANCECHANGED_CB` on `dialog` reuses `GUI_CB_INT` (`2`), delivering `arg1 = dark ? 1 : 0`.

### 2.3 Modifier Bitmask (`gui_pack_status`)

| Bit | Constant | Meaning |
| --- | --- | --- |
| `1 << 0` | `GUI_MOD_SHIFT` | Shift held (`iup_isshift(s)`) |
| `1 << 1` | `GUI_MOD_CTRL` | Control held (`iup_iscontrol(s)`) |
| `1 << 2` | `GUI_MOD_ALT` | Alt / Option held (`iup_isalt(s)`) |
| `1 << 3` | `GUI_MOD_META` | Command / Super held (`iup_issys(s)`) |
| `1 << 4` | `GUI_MOD_DOUBLE` | Double-click (`iup_isdouble(s)`) |
| `1 << 5` | `GUI_MOD_BTN1` | Primary button down (`iup_isbutton1(s)`) |
| `1 << 6` | `GUI_MOD_BTN2` | Middle button down (`iup_isbutton2(s)`) |
| `1 << 7` | `GUI_MOD_BTN3` | Secondary button down (`iup_isbutton3(s)`) |

### 2.4 Pointer Motion Coalescing

When `GUI_CB_MOTION` enqueues into the ring buffer:
- If `g_pending_count > 0`, inspect the most recently enqueued entry (`tail - 1`).
- If its `target == ih` and `strcmp(callback, "MOTION_CB") == 0`, overwrite `arg1`, `arg2`, `arg3`, and `queued_at` in place without advancing `g_tail` or incrementing `g_pending_count`.
- All other callback kinds are never coalesced.

### 2.5 C Draw Helpers

Exported with `ONDE_GUI_EXPORT`:

```c
ONDE_GUI_EXPORT void gui_draw_linear_gradient_stops(
    void* ih,
    int32_t x1, int32_t y1, int32_t x2, int32_t y2,
    double angle,
    const char* packed_colors, /* '\n'-delimited "R G B" or "R G B A" strings */
    const float* offsets,      /* length == count, values in [0.0, 1.0] */
    int32_t count              /* clamped to [2, 32] */
);

ONDE_GUI_EXPORT void gui_draw_radial_gradient_stops(
    void* ih,
    int32_t cx, int32_t cy, int32_t radius,
    const char* packed_colors,
    const float* offsets,
    int32_t count
);

ONDE_GUI_EXPORT void gui_draw_rgba(
    void* ih,
    int32_t x, int32_t y, int32_t w, int32_t h,
    const uint8_t* pixels,     /* RGBA8888, length >= img_w * img_h * 4 */
    int32_t img_w, int32_t img_h
);
```

`gui_draw_rgba` MUST release its temporary `IupImageRGBA` handle (clearing `IupSetHandle(name, NULL)` and calling `IupDestroy(img)`) before returning so repeated blits never leak native images.

---

## 3. `gui.canvas` & `DrawContext` Specification

### 3.1 Constructors

- **Imperative:** `gui.canvas(options?) -> CanvasElement`
- **Declarative:** `h.canvas(props?) -> VNode`

#### Options / Props (in addition to `CommonProps`)

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `border` | `boolean` | `false` | Native canvas border (`BORDER`). |
| `transparent` | `boolean` | `false` | Enables universal per-pixel alpha compositing (`_ONDE_TRANSPARENT`): backing buffer clears to transparent at `IupDrawBegin` and composites over parent cards/frames/tabs instead of replacing pixels or filling with `DLGBGCOLOR`. Enabled by default on `surface`. |
| `canFocus` | `boolean` | `false` | Whether the canvas accepts keyboard focus (`CANFOCUS`). |
| `cursor` | `string` | `"default"` | Cursor keyword (CSS or IUP name). |
| `onDraw` | `(g: DrawContext, ev: DrawEvent) => void` | — | Invoked on native `ACTION` and coalesced `canvas.redraw()`. |
| `onResize` | `(ev: { target, width, height }) => void` | — | Fires on `RESIZE_CB`. |
| `onPointerDown` | `(ev: PointerEvent) => void` | — | Fires on `BUTTON_CB` when `pressed === true`. |
| `onPointerUp` | `(ev: PointerEvent) => void` | — | Fires on `BUTTON_CB` when `pressed === false`. |
| `onPointerMove` | `(ev: PointerMoveEvent) => void` | — | Fires on `MOTION_CB`. |
| `onPointerEnter` | `(ev: BaseEvent) => void` | — | Fires on `ENTERWINDOW_CB`. |
| `onPointerLeave` | `(ev: BaseEvent) => void` | — | Fires on `LEAVEWINDOW_CB`. |
| `onWheel` | `(ev: WheelEvent) => void` | — | Fires on `WHEEL_CB`. |
| `onFocus` / `onBlur` | `(ev: BaseEvent) => void` | — | Fire on `GETFOCUS_CB` / `KILLFOCUS_CB`. |
| `onKey` | `(ev: { target, key }) => void` | — | Fires on `K_ANY`. |

#### Event Payloads

- `DrawEvent`: `{ target, width, height }`
- `PointerEvent`: `{ target, x, y, button, pressed, doubleClick, shift, ctrl, alt, meta, buttons }`
  - `button`: `1` (primary/left), `2` (middle), `3` (secondary/right), or raw IUP code.
  - `buttons`: bitmask (`1` = primary, `2` = middle, `4` = secondary).
- `PointerMoveEvent`: `{ target, x, y, shift, ctrl, alt, meta, buttons }`
- `WheelEvent`: `{ target, delta, x, y, shift, ctrl, alt, meta, buttons }` (`delta` = `arg3 / 1000`).

### 3.2 Paint Lifecycle & `canvas.redraw()`

- Calling `canvas.redraw()` marks the canvas dirty and schedules a single flush via `queueMicrotask`.
- Calling `canvas.redraw()` multiple times in one JS turn MUST result in at most **one** paint pass.
- If the canvas is destroyed or unmapped (`width <= 0 || height <= 0`), the paint pass is skipped without error.
- Paint execution MUST wrap `onDraw` as:
  ```js
  symbols.IupDrawBegin(handle);
  try {
      onDraw(ctx, { target: canvas, width, height });
  } finally {
      symbols.IupDrawEnd(handle);
  }
  ```
- Native `ACTION` events drained through `gui_drain()` invoke the same paint path (and clear any pending dirty flag so a queued `redraw()` does not double-paint).

### 3.3 `DrawContext` (`g`) API

#### State Properties

| Property | Type | Default | Notes |
| --- | --- | --- | --- |
| `fillStyle` | `string` | `"#000000"` | Any CSS color string. |
| `strokeStyle` | `string` | `"#000000"` | Any CSS color string. |
| `lineWidth` | `number` | `1` | Stroke thickness in logical px (`DRAWLINEWIDTH`). |
| `lineStyle` | `"solid" \| "dashed" \| "dotted"` | `"solid"` | Maps to `STROKE` / `STROKE_DASH` / `STROKE_DOT`. |
| `font` | `string \| null` | `null` | IUP font string (`DRAWFONT`); `null` inherits dialog default. |
| `textAlign` | `"left" \| "center" \| "right"` | `"left"` | Horizontal alignment for `fillText` when `w` is provided. |

#### Methods

| Method | Signature | Semantics |
| --- | --- | --- |
| `clearParent` | `() => void` | Calls `IupDrawParentBackground(ih)`. |
| `clear` | `(color: string) => void` | Fills `(0, 0, width, height)` with `color`. |
| `save` / `restore` | `() => void` | Pushes/pops IUP draw transform & clip state (`IupDrawSave` / `IupDrawRestore`). |
| `saveLayer` | `(opacity: number) => void` | Calls `IupDrawSaveLayer(ih, Math.round(clamp(opacity, 0, 1) * 255))`; paired with `restore()`. |
| `translate` / `scale` / `rotate` | `(tx, ty)` / `(sx, sy)` / `(deg)` | Wraps `IupDrawTranslate` / `IupDrawScale` / `IupDrawRotate`. |
| `clipRect` / `clipRoundRect` / `resetClip` | `(x, y, w, h)` / `(x, y, w, h, r)` / `()` | Sets/resets clipping region. Converts `(x, y, w, h)` to inclusive IUP `(x1, y1, x2, y2)` = `(x, y, x + w - 1, y + h - 1)`. |
| `line` | `(x1, y1, x2, y2) => void` | Strokes line with `strokeStyle`, `lineWidth`, `lineStyle`. |
| `fillRect` / `strokeRect` | `(x, y, w, h) => void` | Fills or strokes axis-aligned rectangle. |
| `fillRoundRect` / `strokeRoundRect` | `(x, y, w, h, r) => void` | Fills or strokes rounded rectangle (`r` clamped to `min(w, h) / 2`). |
| `fillEllipse` / `strokeEllipse` | `(x, y, w, h) => void` | Fills or strokes ellipse inscribed in `(x, y, w, h)`. |
| `arc` | `(x, y, w, h, startDeg, endDeg, fill?) => void` | Draws arc/pie slice (`IupDrawArc`). |
| `linearGradient` | `(x, y, w, h, cssAngleDeg, stops) => void` | `stops`: `Array<{ offset: number, color: string }>`. |
| `radialGradient` | `(cx, cy, radius, stops) => void` | Draws radial gradient centered at `(cx, cy)`. |
| `fillSvgPath` / `strokeSvgPath` | `(d: string, opts?: SvgDrawOpts) => void` | Renders SVG path `d` via LRU-cached `IupDrawPathSetSvg`. `opts`: `{ x, y, size, width, height, viewBox = 24, rule = "nonzero" }`. |
| `fillText` | `(text: string, x, y, w?, h?) => void` | Draws UTF-8 text (`IupDrawText`) using `fillStyle` and `font`. |
| `measureText` | `(text: string, font?) => { width, height }` | Returns pixel dimensions via `IupDrawGetTextSize`. |
| `textMetrics` | `(font?) => { ascent, descent, lineHeight }` | Returns font metrics via `IupDrawGetTextMetrics`. |
| `focusRect` | `(x, y, w, h) => void` | Draws native OS focus rectangle (`IupDrawFocusRect`). |
| `blitRGBA` | `(pixels: Uint8Array, x, y, w, h, imgW?, imgH?) => void` | Validates `pixels.byteLength >= imgW * imgH * 4` and invokes `gui_draw_rgba`. |

---

## 4. CSS Subset Specification (`Onde-CSS-1`)

### 4.1 Stylesheet Grammar (`gui.styleSheet(cssText)`)

CSS rules apply **strictly to `surface` widgets** (never to native OS controls like `button` or `text`, whose native toolkits do not share a CSS engine across Cocoa/GTK/Win32).

```ebnf
stylesheet     := (whitespace | comment | rule | media_rule)* ;
comment        := "/*" .*? "*/" ;

media_rule     := "@media" "(" "prefers-color-scheme" ":" ("dark" | "light") ")"
                  "{" (whitespace | comment | rule)* "}" ;

rule           := selector_list "{" declaration_list "}" ;
selector_list  := selector ("," selector)* ;
selector       := ":root"
                | type_part? id_part? class_part* pseudo_part* ;
                  (* at least one of type_part, id_part, or class_part MUST be present *)
type_part      := "surface" ;
id_part        := "#" ident ;
class_part     := "." ident ;
pseudo_part    := ":" ("hover" | "active" | "checked" | "focus" | "disabled") ;

declaration_list := (declaration (";" declaration)* ";"?)? ;
declaration      := property ":" value ;
property         := "--" custom_ident | ident ;
value            := <any characters up to unparenthesized ";" or "}"> ;
```

#### Error Handling & Recovery

- Unknown properties inside a declaration block are silently ignored (standard CSS forward-compatibility).
- Unknown or unsupported at-rules (anything other than `@media (prefers-color-scheme: dark|light)`) are skipped cleanly by matching balanced `{ ... }`.
- Selectors containing unsupported combinators or types (whitespace, `>`, `+`, `~`, `[attr]`, or type names other than `surface`) are ignored without throwing; valid sibling selectors in a comma-separated list still apply.
- Empty or whitespace-only `cssText` produces a valid empty `StyleSheet`.

### 4.2 Supported Properties & Value Syntax

Property names are accepted in **both** kebab-case (`border-radius`) and camelCase (`borderRadius`) in JS style objects, and normalized internally to camelCase. Custom properties (`--*`) preserve exact case.

#### Colors

Accepted everywhere a `<color>` is expected:
- `#rgb` (3 hex digits, expanded to `#rrggbb`, `a = 255`)
- `#rgba` (4 hex digits, expanded to `#rrggbbaa`)
- `#rrggbb` (6 hex digits, `a = 255`)
- `#rrggbbaa` (8 hex digits)
- `rgb(r, g, b)` and `rgba(r, g, b, a)` — comma-separated or space-separated with `/ a` (`rgb(37 99 235 / 0.5)`). `r,g,b` clamped to `[0, 255]`; `a` in `[0, 1]` (or `0%..100%`).
- `transparent` → `{ r: 0, g: 0, b: 0, a: 0 }`
- `currentColor` (case-insensitive) → resolves to the element's computed `color` property.
- Basic CSS named colors (`black`, `white`, `red`, `green`, `blue`, `yellow`, `cyan`, `magenta`, `gray`, `grey`, `orange`, `purple`, `pink`, `silver`, `navy`, `teal`).

#### Gradients (valid in `background`)

- `linear-gradient([<angle> | to <side-or-corner> ,] <color-stop>, <color-stop> [, ...])`
  - Default direction if omitted: `180deg` (`to bottom`).
  - Direction keywords: `to top` (`0deg`), `to right` (`90deg`), `to bottom` (`180deg`), `to left` (`270deg`), plus corners (`to top right` = `45deg`, `to bottom right` = `135deg`, `to bottom left` = `225deg`, `to top left` = `315deg`).
  - `<color-stop>`: `<color> [<percentage>]`. If offsets are omitted, first stop defaults to `0%`, last to `100%`, and intermediate stops are linearly interpolated.
- `radial-gradient(<color-stop>, <color-stop> [, ...])`
  - Centered at `(w / 2, h / 2)` with radius `hypot(w / 2, h / 2)`.

#### Box, Border, Typography, Layout & Cursor Properties

| Property | Accepted Values | Default |
| --- | --- | --- |
| `background` | `<color> \| linear-gradient(...) \| radial-gradient(...) \| none` | `"transparent"` |
| `backgroundColor` | `<color>` (overridden by `background` if `background` appears later) | `"transparent"` |
| `color` | `<color>` | `"var(--sys-fg)"` |
| `opacity` | `number` (`0..1`) or numeric string | `1` |
| `border` | `"none"` or `"<width> <style> <color>"` (any order) | `"none"` |
| `borderWidth` | `number \| "<n>px"` | `0` |
| `borderStyle` | `"none" \| "solid" \| "dashed" \| "dotted"` | `"none"` |
| `borderColor` | `<color>` | `"currentColor"` |
| `borderRadius` | `number \| "<n>px" \| "<n>%"` (`50%` or `>= min(w,h)/2` produces a pill/circle) | `0` |
| `outline` | `"none"` or `"<width> <style> <color>"` | `"none"` |
| `outlineWidth` / `outlineStyle` / `outlineColor` | Same as `border*` | `0` / `"none"` / `"var(--sys-focus-ring)"` |
| `outlineOffset` | `number \| "<n>px"` (distance outside border box) | `2` |
| `padding` | `number \| "<n>px"` (1/2/3/4 space-separated values) or `[v, h]` / `[t, r, b, l]` | `[0, 0, 0, 0]` |
| `paddingTop` / `paddingRight` / `paddingBottom` / `paddingLeft` | `number \| "<n>px"` | `0` |
| `width` / `height` | `number \| "<n>px" \| "auto"` | `"auto"` |
| `minWidth` / `minHeight` | `number \| "<n>px"` | `0` |
| `fontFamily` | `string` (first font family before comma if fallback stack provided) | `"var(--sys-font-family)"` |
| `fontSize` | `number \| "<n>px"` | `"var(--sys-font-size)"` |
| `fontWeight` | `"normal" \| "bold" \| 100..900` (`>= 600` maps to IUP `Bold`) | `"normal"` |
| `fontStyle` | `"normal" \| "italic"` | `"normal"` |
| `textAlign` | `"left" \| "center" \| "right"` | `"center"` |
| `flexDirection` | `"row" \| "row-reverse" \| "column" \| "column-reverse"` | `"row"` |
| `justifyContent` | `"flex-start" \| "center" \| "flex-end" \| "space-between"` | `"center"` |
| `alignItems` | `"flex-start" \| "center" \| "flex-end"` | `"center"` |
| `gap` | `number \| "<n>px"` | `6` |
| `cursor` | `"default" \| "pointer" \| "text" \| "move" \| "crosshair" \| "not-allowed"` | `"default"` |

#### Cursor Mapping

| CSS `cursor` | IUP `CURSOR` |
| --- | --- |
| `"default"` | `"ARROW"` |
| `"pointer"` | `"HAND"` |
| `"text"` | `"IBEAM"` |
| `"move"` | `"MOVE"` |
| `"crosshair"` | `"CROSS"` |
| `"not-allowed"` | `"NO"` |

### 4.3 Custom Properties & `var()` Resolution

1. Any property key starting with `--` defines a CSS custom property.
2. Variable lookup order (highest priority first):
   1. Element's resolved custom properties (from matching `style` and `className` rules, respecting active pseudo-states)
   2. App-level overrides (`gui.theme.setVars(...)`)
   3. Active `:root` rules in per-surface `styleSheet` (matching `@media (prefers-color-scheme)` overrides base `:root`)
   4. Active `:root` rules in global `gui.theme.use(sheet)` stylesheets (later sheets override earlier ones)
   5. Built-in `--sys-*` system theme tokens
3. Substitution syntax: `var(--name)` or `var(--name, <fallback>)`.
   - `<fallback>` MAY itself contain nested `var(...)` calls or commas (e.g., `var(--bg, rgba(0, 0, 0, 0.2))`), parsed by tracking balanced parentheses.
   - Recursive expansion is bounded by a `visited` set per resolution chain: if `--a` references `--b` which references `--a`, the cycle resolves to the fallback (or `""` if none) without infinite recursion.
   - `var()` substitution runs **before** shorthand/color/gradient parsing, so `border: "1px solid var(--sys-border)"` and `background: "linear-gradient(180deg, var(--a), var(--b))"` work uniformly.

### 4.4 Cascade & Specificity Rules

When computing the active style of a `surface` for current state `{ hover, active, checked, focused, disabled }`:

1. **Origin layers** (applied lowest → highest):
   1. Global `gui.theme` stylesheets (`gui.theme.use(sheet)`, in registration order)
   2. Per-surface `styleSheet` prop
   3. Per-surface `style` prop (if array, applied left → right)
2. **Matching within a stylesheet:**
   - A rule's `@media` condition (if present) MUST match `gui.theme.isDark`.
   - If the selector specifies an `#id`, it MUST equal the surface's `name` prop.
   - Every `.class` in the selector MUST be present in the element's `className` token list.
   - Every pseudo-class in the selector MUST be active in the element's current state.
   - Matching rules are sorted by `(pseudoRank, idCount, classCount, typeCount, pseudoCount, sourceOrder)`, where `idCount` is `0 | 1` (`#name` outranks `.class`, which outranks `surface`), and `pseudoRank` follows the canonical interaction precedence:
     - `0`: base (no pseudo-class)
     - `1`: `:checked`
     - `2`: `:hover`
     - `3`: `:checked:hover`
     - `4`: `:active` (and `:checked:active`, etc.)
     - `5`: `:focus`
     - `6`: `:disabled` (always wins over interactive states)
3. **Matching within a JS `style` object:**
   - Base declarations apply first, followed by any matching pseudo-state sub-objects (`":checked"`, `":hover"`, `":checked:hover"`, `":active"`, `":focus"`, `":disabled"`) in the exact `pseudoRank` order above.

---

## 5. System Theme (`gui.theme`) Specification

### 5.1 Built-In `--sys-*` Tokens

| Token | Source / Formula | Light Fallback | Dark Fallback |
| --- | --- | --- | --- |
| `--sys-bg` | `IupGetGlobal("DLGBGCOLOR")` | `#f0f0f0` | `#202020` |
| `--sys-fg` | `IupGetGlobal("DLGFGCOLOR")` | `#000000` | `#ffffff` |
| `--sys-surface` | `IupGetGlobal("TXTBGCOLOR")` | `#ffffff` | `#2d2d2d` |
| `--sys-surface-fg` | `IupGetGlobal("TXTFGCOLOR")` | `#000000` | `#ffffff` |
| `--sys-accent` | `IupGetGlobal("ACCENTCOLOR")` | `#007aff` | `#0a84ff` |
| `--sys-selection` | `IupGetGlobal("TXTHLCOLOR")` | `#b3d7ff` | `#3f638b` |
| `--sys-link` | `IupGetGlobal("LINKFGCOLOR")` | `#0068da` | `#419cff` |
| `--sys-danger` | `IupGetGlobal("ERRORCOLOR")` | `#ff3b30` | `#ff453a` |
| `--sys-font-family` | `IupGetGlobal("DEFAULTFONTFACE")` | `"Helvetica"` | `"Helvetica"` |
| `--sys-font-size` | `IupGetGlobal("DEFAULTFONTSIZE") + "px"` | `"13px"` | `"13px"` |
| `--sys-accent-fg` | Relative luminance of `--sys-accent` > `0.179` ? `"#000000"` : `"#ffffff"` | `#ffffff` | `#ffffff` |
| `--sys-accent-hover` | Light mode: darken `--sys-accent` 10%; Dark mode: lighten `--sys-accent` 10% | derived | derived |
| `--sys-accent-active` | Light mode: darken `--sys-accent` 18%; Dark mode: lighten `--sys-accent` 18% | derived | derived |
| `--sys-muted-fg` | `mix(--sys-fg, --sys-bg, 0.40)` | derived | derived |
| `--sys-border` | `withAlpha(--sys-fg, isDark ? 0.22 : 0.16)` | derived | derived |
| `--sys-border-strong` | `withAlpha(--sys-fg, isDark ? 0.36 : 0.28)` | derived | derived |
| `--sys-hover-bg` | `withAlpha(--sys-fg, isDark ? 0.10 : 0.07)` | derived | derived |
| `--sys-active-bg` | `withAlpha(--sys-fg, isDark ? 0.16 : 0.13)` | derived | derived |
| `--sys-focus-ring` | `withAlpha(--sys-accent, 0.50)` | derived | derived |
| `--sys-radius` | Constant default | `"6px"` | `"6px"` |

### 5.2 `gui.theme` API

`gui.theme` is a singleton plain object (NOT a variable-trapping Proxy):

- `gui.theme.isDark: boolean` — `true` iff `IupGetGlobal("DARKMODE") === "YES"`.
- `gui.theme.appearance: "system" | "light" | "dark"` — reading returns normalized `IupGetGlobal("APPEARANCE")`; writing validates the enum, calls `IupSetGlobal("APPEARANCE", val.toUpperCase())`, refreshes `--sys-*`, and triggers a coalesced repaint of all mounted surfaces.
- `gui.theme.getVar(name: string): string | undefined` — resolves a variable name (accepts `"--sys-accent"`).
- `gui.theme.setVars(vars: Record<string, string | number | null>): void` — merges app-level overrides (`null`/`undefined` deletes the override) and schedules a coalesced repaint.
- `gui.theme.clearVars(): void` — clears all app-level overrides and schedules a coalesced repaint.
- `gui.theme.use(sheet: StyleSheet): () => void` — registers a global stylesheet and returns an unregister function.
- `gui.theme.unuse(sheet: StyleSheet): void` — unregisters a global stylesheet.
- `gui.theme.addCss(cssText: string): () => void` — shorthand for `gui.theme.use(gui.styleSheet(cssText))` (GTK-style CSS resource registration).
- `gui.theme.addCssFile(filePath: string): () => void` — reads a UTF-8 `.css` file via `node:fs` and registers it with `gui.theme.use(...)`, returning an unregister function.
- `gui.theme.onChange(listener: (theme) => void): () => void` — subscribes to appearance/token changes.
- `gui.theme.refresh(): void` — re-reads IUP globals; called automatically whenever any tracked `dialog` receives `APPEARANCECHANGED_CB`.

---

## 6. Reactive CSS-in-JS `Proxy` Specification

### 6.1 Per-Widget `surface.style`

Every `surface` exposes a reactive `style` property backed by a deep `Proxy`:

- When a **plain JS object** is supplied via `gui.surface({ style: obj })` or `surface.style = obj`, `surface` **deep-clones** its base properties and pseudo-state sub-objects before wrapping in a `Proxy`, so mutating `btnA.style.background` never mutates `obj` or `btnB`.
- Reading a pseudo-state key (e.g., `surface.style[":hover"]`):
  - If already an object, returns its reactive sub-Proxy.
  - Modifying `surface.style[":hover"].background = "#1d4ed8"` invalidates the surface's style cache and schedules a single coalesced `surface.redraw()` (and auto-size check if a sizing property changed).
- Writing a property on `surface.style`:
  - Accepts camelCase (`borderRadius`) or kebab-case (`"border-radius"`), normalizing non-`--` keys to camelCase.
  - If `Object.is(prev, next)`, the write is a no-op (no invalidation, no repaint).
  - Deleting a property (`delete surface.style.border`) clears it and schedules a repaint.
- Setting `surface.style = next` accepts:
  - Plain object → cloned & wrapped in a per-widget reactive Proxy.
  - Shared reactive style (from `gui.reactiveStyle()`) → subscribed directly (unsubscribing any previous shared style).
  - Inline CSS string (`"background: #2563eb; padding: 8px 16px;"`) → parsed into a style object & wrapped in a reactive Proxy.
  - Array of any of the above (falsy entries skipped) → stored as composed layers; any `gui.reactiveStyle()` entries inside the array are subscribed.
  - `null` / `undefined` → resets to empty reactive Proxy `{}`.

### 6.2 Shared Reactive Styles (`gui.reactiveStyle(initial)`)

```js
const sharedBtn = gui.reactiveStyle({
    background: "var(--sys-accent)",
    color: "var(--sys-accent-fg)",
    borderRadius: 8,
    padding: "8px 16px",
    ":hover": { background: "var(--sys-accent-hover)" },
});

const a = gui.surface({ text: "Save", style: sharedBtn });
const b = gui.surface({ text: "Apply", style: sharedBtn });

sharedBtn.borderRadius = "9999px"; // repaints & resizes BOTH `a` and `b` in one microtask!
```

- Marked with a private symbol (`REACTIVE_STYLE_SYM`) so `surface` recognizes it and subscribes instead of cloning.
- Maintains an internal `Set<() => void>` of surface invalidation callbacks; surfaces remove themselves on `style` replacement and on `surface.destroy()` (zero memory leaks).
- Multiple mutations in one turn coalesce into a single microtask notification per subscriber.

---

## 7. `gui.surface` / `h.surface` Widget Specification

### 7.1 Constructors

- **Imperative:** `gui.surface(options?)` or `gui.surface(text, options?)`
- **Declarative:** `h.surface(props?)` or `h.surface(text, props?)`

### 7.2 Props & Reactive Properties

| Prop / Property | Type | Default | Description |
| --- | --- | --- | --- |
| `text` | `string` | `""` | Label text rendered inside the surface. |
| `icon` | `string \| { svg: string, viewBox?: number, size?: number, color?: string } \| { rgba: Uint8Array, width: number, height: number, size?: number } \| null` | `null` | Inline SVG path string (assumes `viewBox = 24, size = 16`) or descriptor or RGBA icon. |
| `style` | `SurfaceStyle \| string \| Array<SurfaceStyle \| string \| false \| null>` | `{}` | Reactive CSS-in-JS object, shared `reactiveStyle`, inline CSS string, or array. |
| `name` | `string` | `""` | Widget name matched by `#name` CSS selectors (also stored in IUP `NAME`). |
| `className` | `string` | `""` | Space-separated class names matched by `.class` CSS selectors. |
| `styleSheet` | `StyleSheet \| null` | `null` | Local stylesheet scoped to this surface. |
| `checkable` | `boolean` | `false` | If `true` and `checked` is uncontrolled, clicking toggles `checked` automatically. |
| `checked` | `boolean` | `false` | Checked state (activates `:checked` pseudo-class). |
| `disabled` | `boolean` | `false` | Disabled state (activates `:disabled`, blocks clicks/keys). |
| `canFocus` | `boolean` | `true` | Allows keyboard tab focus and Space/Enter activation. |
| `onClick` | `(ev: SurfaceClickEvent) => void` | — | Fires on primary pointer press+release inside bounds, or Space/Enter when focused (unless `disabled`). |
| `onChange` | `(ev: { target, checked: boolean }) => void` | — | Fires when `checkable` surface is toggled. |
| `onPaint` | `(g: DrawContext, info: SurfacePaintInfo) => void` | — | Custom paint hook executed after background/border/content and before focus outline. |
| `onPointerDown` / `onPointerUp` / `onPointerMove` / `onWheel` / `onKey` | handlers | — | Forwarded from underlying canvas for custom interactive controls (e.g., sliders, scrubbers). |

`SurfacePaintInfo`:
```ts
interface SurfacePaintInfo {
    target: SurfaceElement;
    width: number;
    height: number;
    contentRect: { x: number; y: number; width: number; height: number };
    state: { hover: boolean; active: boolean; checked: boolean; focused: boolean; disabled: boolean };
    style: ResolvedSurfaceStyle;
    theme: GuiTheme;
}
```

### 7.3 Interaction State Machine

| Event | Condition | State Change & Action |
| --- | --- | --- |
| `ENTERWINDOW_CB` | always | `hover = true`; redraw |
| `LEAVEWINDOW_CB` | always | `hover = false`; redraw |
| `BUTTON_CB` (btn 1, pressed) | `!disabled` | `active = true`; redraw |
| `BUTTON_CB` (btn 1, released) | `active` | `wasActive = active; active = false`; if `wasActive && !disabled && inBounds(x, y)`: if `checkable`, toggle/compute `nextChecked` & fire `onChange({ target, checked: nextChecked })`; fire `onClick({ target, x, y, ... })`; redraw |
| `GETFOCUS_CB` | `canFocus` | `focused = true`; redraw |
| `KILLFOCUS_CB` | always | `focused = false; active = false`; redraw |
| `K_ANY` (`Space` or `Enter`) | `focused && !disabled` | Same activation as click (toggle `checkable` + `onChange`, fire `onClick`) |

*Note on controlled MVU `checkable` surfaces:* When `onChange` fires, if `surface` is managed by `h.surface`, `onChange` receives `checked: !currentChecked` and the next MVU render commits the authoritative `checked` prop. In imperative mode (`gui.surface({ checkable: true })`), `surface.checked` toggles immediately before invoking `onChange`.

### 7.4 Paint Pipeline (Exact Order)

1. Backing buffer is already cleared to transparent (`rgba(0, 0, 0, 0)`) at `IupDrawBegin` via the universal `_ONDE_TRANSPARENT` canvas contract (so rounded corners & alpha fills composite cleanly over cards, frames, tabs, and dialogs on Cocoa, GTK, and Win32).
2. If `resolved.opacity < 1`, `g.saveLayer(resolved.opacity)`
3. **Background:** compute effective `radius = clamp(resolvedRadius, 0, Math.min(w, h) / 2)`.
   - If `background` is a gradient: `g.save()`, `g.clipRoundRect(0, 0, w, h, radius)` (or `clipRect` if `radius === 0`), draw `linearGradient` / `radialGradient`, `g.restore()`.
   - Else if `background` has `a > 0`: `g.fillStyle = background`, draw `fillRoundRect` (or `fillRect`).
4. **Border:** if `borderWidth > 0 && borderStyle !== "none" && borderColor.a > 0`:
   - Inset rect by `Math.floor(borderWidth / 2)` so stroke never clips outside canvas bounds.
   - Draw `strokeRoundRect` (with `Math.max(0, radius - borderWidth / 2)`) or `strokeRect`.
5. **Content (icon + text):**
   - Compute `contentRect` by insetting `(0, 0, w, h)` by `padding` + `borderWidth`.
   - Measure `iconBox` (`{ w: iconSize, h: iconSize }` if `icon` set, else `0×0`) and `textBox` (`g.measureText(text, resolvedFont)` if `text` non-empty, else `0×0`).
   - Lay out `iconBox` and `textBox` along `flexDirection` (`row`, `row-reverse`, `column`, `column-reverse`) with spacing `gap` (only when both are present), aligned within `contentRect` according to `justifyContent` and `alignItems`.
   - Paint icon (`fillSvgPath` using `icon.color || resolved.color`, or `blitRGBA`) and text (`fillText` using `resolved.color` and `resolvedFont`).
6. **Custom paint hook:** if `onPaint` is set, call `onPaint(g, info)`.
7. **Focus outline:** if `state.focused && !state.disabled`:
   - If `outlineWidth > 0 && outlineStyle !== "none"`: stroke rounded rect around the border box (inset/outset by `outlineOffset`).
   - Else if no `:focus` style rules matched at all: draw subtle fallback `g.focusRect(1, 1, w - 2, h - 2)`.
8. If `resolved.opacity < 1`, `g.restore()`.

### 7.5 Auto-Sizing Algorithm

A surface is **auto-sized** when neither an explicit `size` option nor explicit CSS `width`/`height` (non-`"auto"`) is specified:

1. Resolve base style (font, padding, borderWidth, gap, flexDirection, minWidth, minHeight).
2. Measure text:
   - If canvas handle is mapped, call `measureText(text, font)`.
   - If not yet mapped (before `IupMap`), estimate width ≈ `text.length * fontSize * 0.62` and height ≈ `Math.ceil(fontSize * 1.35)`, then re-measure accurately once upon first map/draw and update `RASTERSIZE` + `IupRefresh` if dimensions changed.
3. Combine icon + text along `flexDirection` + `gap`, add `paddingLeft + paddingRight + 2 * borderWidth` (and vertical equivalents), and clamp to `>= minWidth` / `>= minHeight`.
4. Write `RASTERSIZE = "${Math.ceil(w)}x${Math.ceil(h)}"`.

### 7.6 Declarative MVU (`h.surface`) Diffing & Teardown

- On `patchNode(prevInst, nextVNode)` for `surface`:
  - `style`: structurally compared against previous `style` prop (plain objects, arrays, strings, `reactiveStyle` identity); updated only when different.
  - `text`, `icon`, `name`, `className`, `styleSheet`, `checkable`, `checked`, `disabled`, `canFocus`, `onClick`, `onChange`, `onPaint`: updated only when changed.
  - If any visual prop changed, schedules at most one coalesced `redraw()` (and re-runs auto-sizing if sizing inputs changed).
- On `surface.destroy()`:
  - Unsubscribes from `gui.theme` and any attached `gui.reactiveStyle()` instances.
  - Clears pending redraw flags and delegates to `canvas.destroy()` (which calls `gui_forget(handle)` and `IupDestroy(handle)`).
