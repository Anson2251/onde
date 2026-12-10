# ADR-0018: 2D Canvas, CSS-Subset Styling & Reactive `surface` Widget (`@onde/gui-iup`)

- Status: **proposed (2026-12-09)**.
- Date: 2026-12-09
- Related: [0017 GUI plugin](0017-gui-plugin.md),
  [gui-surface spec](../spec/gui-surface.md),
  [gui-surface-plan](../plans/gui-surface-plan.md),
  [gui-widgets](../reference/gui/README.md),
  [gui-plugin](../reference/gui/plugin.md)

## 1. Context

`@onde/gui-iup` (ADR-0017) now wraps all 48 standard native widgets in IUP 4.1.0, covering standard
desktop forms, lists, tables, trees, pickers, layouts, menus, and OS dialogs. However, desktop
applications routinely need two capabilities that stock OS widgets cannot express cleanly:

1. **Custom 2D drawing (`canvas`):** charts, sparklines, waveforms, custom gauges, image/pixel
   previewers, and interactive hit-tested graphics.
2. **Customizable self-drawn UI controls (`surface`):** pill buttons, icon buttons, toggle chips,
   styled cards, status badges, custom switches, and bespoke controls with rounded corners,
   gradients, hover/active/checked/focus states, and automatic Light/Dark theme adaptation—similar
   in spirit to aardio's `plus` control, but cross-platform and idiomatic for JavaScript.

Investigation of `gen2brain/iup-go` 4.1.0 (already statically linked into `libonde_gui.dylib`)
established three key facts:

- **Full vector drawing is already compiled in (+0 KB binary cost):** `iupdraw.h` exposes rounded
  rectangles, clipped rounded rects, single- and multi-stop linear/radial gradients, affine
  transforms, alpha layers (`IupDrawSaveLayer`), text measurement (`IupDrawGetTextSize` /
  `IupDrawGetTextMetrics`), RGBA image blitting, and **native SVG path parsing, hit-testing, and
  rendering (`IupDrawPathSetSvg` / `IupDrawPathContains`)**.
- **Zero-re-entrancy offscreen drawing already works natively:** On macOS (`iupcocoa_draw.m` /
  `iupcocoa_canvas.m`), `IupDrawBegin`/`IupDrawEnd` renders into a Retina-scaled
  `NSBitmapImageRep` (`_IUPCOCOA_CANVAS_BUFFER`), sets `_IUPCOCOA_BUFFER_PENDING`, and triggers
  `[view setNeedsDisplay:YES]`, which blits the bitmap in `drawRect:` *without* re-firing `ACTION`.
  GTK (Cairo offscreen surface) and Win32 (double-buffered DC/WDL) follow the same pattern.
  JavaScript can therefore paint safely during `gui_drain()` turns with zero FFI re-entrancy and
  zero idle polling timers.
- **Live OS theme colors are already exposed by IUP:** `DLGBGCOLOR`, `DLGFGCOLOR`, `TXTBGCOLOR`,
  `TXTFGCOLOR`, `TXTHLCOLOR`, `ACCENTCOLOR`, `ERRORCOLOR`, `LINKFGCOLOR`, `DEFAULTFONTFACE`,
  `DEFAULTFONTSIZE`, and `DARKMODE` are populated from native OS APIs (`NSColor` on macOS, GTK
  style context on Linux, Win32 system colors on Windows) and refreshed whenever the OS fires
  `APPEARANCECHANGED_CB`.

This ADR defines the three-layer architecture for **`gui.canvas`**, **`gui.theme` + CSS subset**,
and **`gui.surface`** inside `@onde/gui-iup`.

## 2. Options Considered

| # | Approach | Pros | Cons |
| --- | --- | --- | --- |
| A | **Two-layer `canvas` + CSS-subset `surface` built over IUP 4.1.0 `IupDraw*`** | +0 KB native binary bloat; zero new third-party/Rust/GPU deps; preserves ADR-0017 zero-re-entrancy; familiar CSS vocabulary + `--sys-*` OS theme variables; works identically in imperative and MVU (`h.surface`) modes | Limited to 2D vector primitives in `IupDraw*` (no native Gaussian `box-shadow` blur shader or WebGL); relies on IUP's per-OS draw drivers |
| B | **Add an embedded software/GPU rasterizer (TinySkia / Skia / Vello) inside `@onde/gui-iup`** | Pixel-identical anti-aliasing and blur filters across OSes; fast offscreen rendering | Adds 1.5–15 MB to the plugin binary; introduces Rust/C++ text shaping (`cosmic-text`/HarfBuzz) duplication; loses native OS font rendering & subpixel hinting |
| C | **Direct aardio `plus`-style API (`skin({ background = { hover = 0xFF... } })` + nested child containers)** | Familiar to aardio users | Non-standard `0xAARRGGBB` ints and bespoke property names; mixing native child widgets inside a self-drawn control causes fragile clipping/focus bugs across Cocoa/GTK/Win32 |
| D | **Embed a system WebView for custom-styled sections** | Full HTML/CSS | Heavy memory footprint, IPC boundary between DOM and native IUP widgets, inconsistent native feel |

## 3. Decision

**Adopt Option A: add `gui.canvas` (`IupCanvas` + `IupDraw*`), a focused CSS-subset styling & live
`--sys-*` theme engine (`gui.theme` + `gui.styleSheet`), and a reactive CSS-in-JS `gui.surface`
leaf widget inside `@onde/gui-iup`.**

*(A future optional pixel-buffer renderer such as TinySkia can still plug straight into
`canvas.blitRGBA()` without changing `gui.canvas` or `gui.surface`.)*

---

### 3.1 Layer 1 — `gui.canvas` / `h.canvas`

#### Native Shim Extensions (`shim/gui_shim.h` & `shim/gui_shim.c`)

To support interactive canvases and theme change notifications while keeping all callbacks strictly
non-re-entrant through `gui_drain()`:

1. **Extend `GuiPending` and `GuiDispatch`** from 2 to 4 `int32_t` payload slots:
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
   Existing callbacks simply pass `0` for `arg3`/`arg4`.
2. **Add canvas & theme callback kinds to `GuiCallbackKind`:**
   - `GUI_CB_BUTTON = 10` — `int (Ihandle*, int button, int pressed, int x, int y, char* status)`
     → `arg1 = x`, `arg2 = y`, `arg3 = (button & 0xFF) | ((pressed ? 1 : 0) << 8)`,
     `arg4 = modifier_mask(status)` (bitmask for Shift, Ctrl, Alt, Meta, DoubleClick, Left/Mid/Right).
   - `GUI_CB_MOTION = 11` — `int (Ihandle*, int x, int y, char* status)`
     → `arg1 = x`, `arg2 = y`, `arg3 = modifier_mask(status)`.
     **Motion coalescing:** if the tail entry in the ring buffer is already a `MOTION_CB` for the
     same `Ihandle*`, overwrite its `(x, y, modifiers)` in place so high-rate pointer streams never
     overflow the 512-entry queue.
   - `GUI_CB_WHEEL = 12` — `int (Ihandle*, float delta, int x, int y, char* status)`
     → `arg1 = x`, `arg2 = y`, `arg3 = (int32_t)(delta * 1000.0f)` (milli-ticks),
     `arg4 = modifier_mask(status)`.
   - `APPEARANCECHANGED_CB` on `dialog` uses existing `GUI_CB_INT` (`int (Ihandle*, int dark)`).
3. **Minimal `IupDraw*` C helpers (avoiding awkward FFI pointer arrays):**
   - `gui_draw_linear_gradient_stops(void* ih, int32_t x1, int32_t y1, int32_t x2, int32_t y2, double angle, const char* packed_colors, const float* offsets, int32_t count)` — splits `\n`-delimited color strings on the C stack and calls `IupDrawLinearGradientStops`.
   - `gui_draw_radial_gradient_stops(void* ih, int32_t cx, int32_t cy, int32_t radius, const char* packed_colors, const float* offsets, int32_t count)`.
   - `gui_draw_rgba(void* ih, int32_t x, int32_t y, int32_t w, int32_t h, const uint8_t* pixels, int32_t img_w, int32_t img_h)` — draws an RGBA buffer via a temporary/reusable `IupImageRGBA` handle and frees it safely, preventing global IUP handle-table leaks.

All other `IupDraw*` primitives (`IupDrawBegin`, `IupDrawEnd`, `IupDrawSave`, `IupDrawRestore`,
`IupDrawSaveLayer`, `IupDrawTranslate`, `IupDrawScale`, `IupDrawRotate`, `IupDrawSetClipRect`,
`IupDrawSetClipRoundedRect`, `IupDrawResetClip`, `IupDrawParentBackground`, `IupDrawLine`,
`IupDrawRectangle`, `IupDrawRoundedRectangle`, `IupDrawArc`, `IupDrawEllipse`, `IupDrawPath*`,
`IupDrawText`, `IupDrawGetSize`, `IupDrawGetTextSize`, `IupDrawGetTextMetrics`,
`IupDrawFocusRect`) are bound directly in `lib/binding.js`.

#### JavaScript `canvas` & `DrawContext` API

```js
const c = gui.canvas({
    size: "320x180",
    border: false,
    canFocus: true,
    onDraw(g, ev) {
        g.clearParent();
        g.fillStyle = "#2563eb";
        g.fillRoundRect(8, 8, ev.width - 16, ev.height - 16, 10);
        g.fillStyle = "#ffffff";
        g.font = "Helvetica, Bold 14";
        g.fillText("Hello Canvas", 24, 28);
    },
    onPointerDown: (ev) => { /* ev.x, ev.y, ev.button, ev.shift, ev.ctrl, ev.alt, ev.meta, ev.doubleClick */ },
    onPointerUp: (ev) => { /* ... */ },
    onPointerMove: (ev) => { /* ... */ },
    onPointerEnter: () => {},
    onPointerLeave: () => {},
    onWheel: (ev) => { /* ev.delta, ev.x, ev.y */ },
    onResize: (ev) => { /* ev.width, ev.height */ },
    onFocus: () => {},
    onBlur: () => {},
    onKey: (ev) => { /* ev.key */ },
});
c.redraw(); // schedules a single coalesced paint pass
```

**Paint safety contract:**
- `canvas.redraw()` coalesces multiple requests in the same turn via `queueMicrotask`.
- When painting, the wrapper calls `IupDrawBegin(handle)`, executes `onDraw(g, { width, height, target })` inside `try { ... } finally { IupDrawEnd(handle); }`, guaranteeing `IupDrawEnd` is always balanced even if user code throws.
- `DrawContext` (`g`) normalizes all CSS color strings (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `transparent`) to IUP `"R G B"` / `"R G B A"` strings.
- `g` methods: `clearParent()`, `clear(color)`, `save()`, `restore()`, `saveLayer(opacity)`, `translate(x, y)`, `scale(sx, sy)`, `rotate(deg)`, `clipRect(x, y, w, h)`, `clipRoundRect(x, y, w, h, r)`, `resetClip()`, `line(x1, y1, x2, y2)`, `fillRect(x, y, w, h)`, `strokeRect(x, y, w, h)`, `fillRoundRect(x, y, w, h, r)`, `strokeRoundRect(x, y, w, h, r)`, `fillEllipse(x, y, w, h)`, `strokeEllipse(x, y, w, h)`, `arc(x, y, w, h, a1, a2)`, `linearGradient(x, y, w, h, angleDeg, stops)`, `radialGradient(cx, cy, r, stops)`, `fillSvgPath(d, opts?)`, `strokeSvgPath(d, opts?)`, `fillText(text, x, y, w?, h?)`, `measureText(text, font?)`, `textMetrics(font?)`, `focusRect(x, y, w, h)`, `blitRGBA(pixels, x, y, w, h, imgW?, imgH?)`.
- SVG path handles (`IupDrawPathCreate` + `IupDrawPathSetSvg`) are cached in a bounded LRU map (e.g., 256 entries) keyed by SVG `d` string so icon-heavy UIs never re-parse path strings per frame.

---

### 3.2 Layer 2 — System Theme (`gui.theme`) & CSS Subset (`gui.styleSheet`)

#### System Theme Variables (`--sys-*`)

`gui.theme` maintains the live system palette backed by IUP globals and automatically updated when
any tracked dialog fires `APPEARANCECHANGED_CB` or when `gui.theme.appearance` is changed:

**Direct OS tokens (read from IUP globals):**

| Variable | IUP Global | Meaning |
| --- | --- | --- |
| `--sys-bg` | `DLGBGCOLOR` | Window / dialog background |
| `--sys-fg` | `DLGFGCOLOR` | Primary foreground text |
| `--sys-surface` | `TXTBGCOLOR` | Card / elevated / input surface |
| `--sys-surface-fg` | `TXTFGCOLOR` | Text on elevated surfaces |
| `--sys-accent` | `ACCENTCOLOR` | OS accent color |
| `--sys-selection` | `TXTHLCOLOR` | Selection highlight |
| `--sys-link` | `LINKFGCOLOR` | Hyperlink color |
| `--sys-danger` | `ERRORCOLOR` | Error / destructive color |
| `--sys-font-family` | `DEFAULTFONTFACE` | Native UI font family |
| `--sys-font-size` | `DEFAULTFONTSIZE` | Native UI font size (`"<n>px"`) |

**Derived semantic tokens (computed from OS colors + `DARKMODE`):**

- `--sys-accent-fg`: WCAG-contrasted `#ffffff` or `#000000` against `--sys-accent`
- `--sys-accent-hover` / `--sys-accent-active`: lightened/darkened `--sys-accent` (±10% / ±18%)
- `--sys-muted-fg`: 60% blend of `--sys-fg` toward `--sys-bg`
- `--sys-border`: `--sys-fg` at 16% alpha (light) / 22% alpha (dark)
- `--sys-border-strong`: `--sys-fg` at 28% alpha (light) / 36% alpha (dark)
- `--sys-hover-bg`: `--sys-fg` at 7% alpha (light) / 10% alpha (dark)
- `--sys-active-bg`: `--sys-fg` at 13% alpha (light) / 16% alpha (dark)
- `--sys-focus-ring`: `--sys-accent` at 50% alpha
- `--sys-radius`: `"6px"`

**`gui.theme` API (plain, non-Proxy control object):**
- `gui.theme.isDark` (`boolean`, read-only)
- `gui.theme.appearance` (`"system" | "light" | "dark"`, getter/setter → updates `IupSetGlobal("APPEARANCE", ...)` and refreshes tokens)
- `gui.theme.getVar(name)` — resolves a CSS variable (`"--sys-accent"`, etc.) through system → registered sheets → app overrides
- `gui.theme.setVars(record)` / `gui.theme.clearVars()` — set or clear app-level CSS variable overrides (coalesced repaint of all mounted surfaces)
- `gui.theme.use(sheet)` / `gui.theme.unuse(sheet)` — register/unregister a `StyleSheet` globally (including `:root` variables and `@media (prefers-color-scheme: ...)` rules)
- `gui.theme.addCss(cssText)` / `gui.theme.addCssFile(filePath)` — GTK-style CSS resource loaders (shorthand for parsing & registering a global `StyleSheet`, returning an unregister function)
- `gui.theme.onChange(fn)` — subscribe to appearance/token changes (returns unsubscribe function)
- `gui.theme.refresh()` — manually re-read IUP globals (also called automatically on `APPEARANCECHANGED_CB`)

#### Supported CSS Subset

Every property accepts both camelCase (in JS objects) and kebab-case (in CSS strings or JS objects):

| Category | Properties |
| --- | --- |
| Colors & fill | `background` (solid color, `transparent`, `linear-gradient(...)`, `radial-gradient(...)`), `backgroundColor`, `color`, `opacity` |
| Box & border | `border` (`"<w>px <style> <color>"`), `borderWidth`, `borderStyle` (`solid \| dashed \| dotted \| none`), `borderColor`, `borderRadius` (`<n>`, `"<n>px"`, `"50%"`), `outline`, `outlineOffset`, `padding` (1/2/4-value shorthand or array), `width`, `height`, `minWidth`, `minHeight` |
| Typography | `fontFamily`, `fontSize`, `fontWeight` (`normal \| bold \| 400..900`), `fontStyle` (`normal \| italic`), `textAlign` (`left \| center \| right`) |
| Content layout | `flexDirection` (`row \| row-reverse \| column \| column-reverse`), `justifyContent` (`flex-start \| center \| flex-end \| space-between`), `alignItems` (`flex-start \| center \| flex-end`), `gap` |
| Interaction | `cursor` (`default \| pointer \| text \| move \| crosshair \| not-allowed`) |
| Variables | Any `--custom-name` property; `var(--name)` and `var(--name, fallback)` resolved recursively (with cycle guard) inside any value, including shorthands and gradients |
| Pseudo-states | `:hover`, `:active`, `:checked`, `:focus`, `:disabled` and compounds (e.g. `:checked:hover`, `:checked:active`) |

#### String CSS Parser (`gui.styleSheet(cssText)`)

A lightweight zero-dependency JS parser (~150 lines) scoped strictly to `surface` widgets, supporting:
- `/* ... */` comments
- `:root { --token: value; }`
- `@media (prefers-color-scheme: dark) { ... }` and `@media (prefers-color-scheme: light) { ... }`
- Single-element selectors: `surface`, `#name` (matching a surface's `name` prop, like GTK's `gtk_widget_set_name`), `.btn`, `.btn.primary`, `#deploy-btn:hover`, `#deploy-btn.primary:checked:hover`
- Comma-separated selector lists (`#deploy-btn:hover, .btn:hover { ... }`)

**Explicit non-goals (intentionally unsupported to stay lightweight and native):**
- Strictly scoped to `surface` widgets (native OS widgets like `button`/`text` are not CSS-styled).
- No cross-widget CSS layout engine (multi-widget layout remains native IUP `vbox`/`hbox`/`grid`).
- No DOM combinators (`.a .b`, `.a > .b`, `.a + .b`, attribute selectors).
- No native Gaussian `box-shadow` blur filter in v1.
- No CSS animations/keyframes in v1 (instant state repaints keep idle CPU at 0%).

---

### 3.3 Layer 3 — Reactive `gui.surface` / `h.surface` Widget

`surface` is a **leaf** self-drawn control layered over `gui.canvas`.

#### Reactive `Proxy` on Widget CSS-in-JS Style Objects

To match `GuiElement`'s ergonomic property mutation model (`el.title = "..."`), a surface's CSS-in-JS
style object is wrapped in a deep reactive `Proxy`:

```js
const btn = gui.surface({
    text: "Deploy",
    icon: ICONS.rocket,
    style: {
        background: "var(--sys-accent)",
        color: "var(--sys-accent-fg)",
        borderRadius: "var(--sys-radius)",
        padding: "8px 16px",
        gap: 8,
        fontWeight: "bold",
        cursor: "pointer",
        ":hover": { background: "var(--sys-accent-hover)" },
        ":active": { background: "var(--sys-accent-active)" },
    },
    onClick: () => deploy(),
});

// Direct mutation (including nested pseudo-state objects) triggers a coalesced repaint:
btn.style.background = "#10b981";
btn.style.borderRadius = "9999px";
btn.style[":hover"].background = "#059669";
btn.style["--badge-color"] = "#f59e0b";
delete btn.style.border;
```

- **Isolation vs sharing:**
  - Passing a plain object (`style: { ... }`) clones it into a per-widget reactive Proxy so mutating `btn1.style.color` never leaks to `btn2`.
  - **`gui.reactiveStyle(obj)`** creates a *shared* reactive CSS-in-JS Proxy that notifies every surface referencing it when mutated—useful for live theme editors or shared widget themes in imperative apps.
- **Accepted `style` inputs:** plain object, reactive style Proxy, inline CSS string (`"background: ...; padding: 8px 16px;"`), or an array of any of those (falsy entries ignored, e.g. `style: [baseBtn, isDanger && dangerBtn]`).
- **Declarative MVU (`h.surface`):** `patchNode` performs structural equality diffing on `style`, `className`, `text`, `icon`, `checked`, `disabled`, and `onPaint` props, updating the surface and scheduling a repaint only when an effective value actually changed.

#### State Machine, Cascade, Paint Pipeline & Auto-Sizing

1. **Interaction state machine** (tracked automatically from canvas events):
   - `hover`: `true` on `ENTERWINDOW_CB`, `false` on `LEAVEWINDOW_CB`
   - `active`: `true` on primary `BUTTON_CB` press, `false` on release (fires `onClick` / toggles `checked` + fires `onChange` if release lands inside surface bounds and `!disabled`)
   - `focused`: `true` on `GETFOCUS_CB`, `false` on `KILLFOCUS_CB` (when `canFocus !== false`, `Space` / `Enter` in `K_ANY` triggers activation)
   - `checked`: boolean prop (controlled in MVU via `checked`, or self-toggled in imperative mode when `checkable: true`)
   - `disabled`: boolean prop (`active: false` / `disabled: true`); suppresses pointer/key activation and applies `:disabled` style
2. **Style resolution order (lowest → highest precedence):**
   1. Registered global `gui.theme` stylesheets matching `className` (base → single pseudo → compound pseudo)
   2. Per-surface `styleSheet` matching `className`
   3. Per-surface `style` prop (in array order, base → `:checked` → `:hover` → `:checked:hover` → `:active` → `:focus` → `:disabled`)
3. **Paint pipeline (back → front):**
   1. Transparent backing buffer clear at `IupDrawBegin` via `_ONDE_TRANSPARENT` (universal across Cocoa, GTK, and Win32 so rounded corners & alpha fills blend cleanly over cards, frames, tabs, and dialogs)
   2. Optional `g.saveLayer(opacity)` when `opacity < 1`
   3. Background fill (solid or linear/radial gradient) clipped to `borderRadius`
   4. Border stroke (`borderWidth` / `borderStyle` / `borderColor`) inset by half stroke width
   5. Content layout (SVG `icon` via `IupDrawPathSetSvg` or RGBA image + `text` arranged by `flexDirection`, `gap`, `padding`, `justifyContent`, `alignItems`, `textAlign`)
   6. Optional `onPaint(g, info)` hook (`info = { width, height, contentRect, state, style, theme }`)
   7. Focus outline (`outline` / `outlineOffset`, or native `g.focusRect(...)` fallback when focused without explicit `outline`)
   8. Restore opacity layer if opened
4. **Auto-sizing:** When `size` and explicit `width`/`height` are omitted, `surface` computes its natural pixel size from `measureText(text, resolvedFont)` + `icon.size` + `gap` + `padding` + `borderWidth * 2` (respecting `minWidth` / `minHeight`) and sets `RASTERSIZE`, so `h.surface({ text: "Save", style: btn })` sizes itself naturally inside `hbox`/`vbox` just like a native button.

## 4. Cross-Platform Notes

`canvas({ transparent: true })` (enabled automatically on `surface` via `_ONDE_TRANSPARENT`) is a **universal** contract across all three desktop backends with zero `process.platform` branching in JS:

- **macOS (Cocoa, Phase 1):** Uses `NSBitmapImageRep` (`hasAlpha:YES`) cleared via `CGContextClearRect` at `IupDrawBegin` when `_ONDE_TRANSPARENT` is set and composited via `NSCompositingOperationSourceOver` in `iupcocoaCanvasDrawBuffer`, plus CoreGraphics gradients/paths/SVG and live `NSColor` theme globals refreshed on `APPEARANCECHANGED_CB`.
- **Linux (GTK3/GTK4, future):** Uses Cairo ARGB32 offscreen surface (`_IUPGTK4_CANVAS_BUFFER` / `_IUPGTK_CANVAS_BUFFER`), cleared with `CAIRO_OPERATOR_CLEAR` when `_ONDE_TRANSPARENT` is set and composited with `CAIRO_OPERATOR_OVER`, plus Pango text metrics and GTK theme globals.
- **Windows (Win32, future):** Uses Win32/WDL draw backend (`iupwin_draw_wdl.c`), seeding the backing DC with `DrawThemeParentBackground(dc->hWnd, memDC, &rect)` (or `WM_PRINTCLIENT`) when `_ONDE_TRANSPARENT` is set so rounded corners match parent cards/tabs/groupboxes seamlessly, plus Win32 system colors and dark-mode globals.

## 5. Verification Strategy

1. **CSS & Theme unit tests (headless):** color parser (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `transparent`), gradient parser, shorthand parsers (`border`, `padding`, `outline`), `var(--x, fallback)` recursion & cycle guard, `gui.styleSheet` parser (`:root`, `@media (prefers-color-scheme)`, `.a.b:checked:hover`), reactive `Proxy` mutation coalescing, and `gui.reactiveStyle` shared fan-out.
2. **Canvas & Surface native tests (headless-safe):** `gui.canvas` paint lifecycle (`IupDrawBegin`/`IupDrawEnd` balanced on error), `measureText`, SVG path caching, `blitRGBA`, `gui.surface` auto-sizing, `surface.style` reactive mutation triggering redraw, `gui.theme.appearance = "dark" | "light"` refreshing `--sys-*` tokens, and MVU `h.surface` prop diffing + clean teardown.
3. **Interactive verification:** Add a **Canvas & Surface** tab to `examples/gui-gallery` showcasing custom buttons, icon buttons, toggle chips, cards, custom `onPaint` widgets (sparkline + toggle switch), CSS stylesheet classes, reactive `style` mutation, and live Light/Dark mode switching.

## 6. Risks and Mitigations

- **High-frequency pointer motion flooding the queue:** Mitigated by in-place tail coalescing for `GUI_CB_MOTION` in `gui_shim.c` and microtask-coalesced `redraw()` in JS.
- **`IupDrawGetTextSize` before dialog mapping:** Before a canvas is mapped on Cocoa, `IupDrawGetTextSize` may require an active draw context or mapped handle. Mitigation: map/measure safely with an empirical font-size fallback before mapping and re-measure/resize once on `MAP_CB` if auto-sized.
- **SVG `viewBox` scaling:** `IupDrawPathSetSvg` draws raw SVG path coordinates; `surface` icons must accept `{ svg, viewBox = 24, size = 16 }` and apply `g.translate` + `g.scale(size / viewBox)` so standard 24×24 icons (Lucide, Heroicons, Feather) render crisply at any size.
- **Custom `IupImageRGBA` leak in `blitRGBA`:** Mitigated by the C shim helper `gui_draw_rgba` destroying temporary images immediately after `IupDrawImage` (or reusing a per-canvas scratch handle).
