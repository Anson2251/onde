# Canvas, CSS Subset & Reactive `surface` Implementation Plan (ADR-0018)

Implements [ADR-0018](../adr/0018-gui-canvas-and-surface.md) and
[gui-surface.md](../spec/gui-surface.md) inside `@onde/gui-iup` (`packages/gui-iup/`),
with zero changes to `onde`'s Rust core and zero new external binary dependencies.

## 1. Execution Order & Module Layout

```text
WP1: C shim extensions (4-arg dispatch, pointer/motion/wheel, draw helpers) + binding.js
       │
       ▼
WP2: Low-level 2D canvas (`lib/canvas.js`, DrawContext, SVG cache, blitRGBA, h.canvas)
       │
       ▼
WP3: CSS subset engine & live OS theme (`lib/css.js`, `lib/theme.js`, gui.styleSheet)
       │
       ▼
WP4: Reactive `surface` widget (`lib/surface.js`, reactive style Proxy, h.surface, index.d.ts)
       │
       ▼
WP5: Headless tests, Widget Gallery "Canvas & Surface" tab, and documentation
```

### New & Modified Files

```text
packages/gui-iup/
├── shim/
│   ├── gui_shim.h             # +arg3/arg4 in GuiDispatch, GUI_CB_BUTTON/MOTION/WHEEL, draw helpers
│   └── gui_shim.c             # +motion coalescing, status bitmask, gradient/RGBA draw helpers
├── lib/
│   ├── binding.js             # +IupCanvas, IupDraw*, IupImageRGBA, IupGetGlobal/SetGlobal, shim helpers
│   ├── events.js              # +4-arg dispatch decode, canvas pointer/wheel/focus & appearance events
│   ├── canvas.js              # [NEW] gui.canvas(), DrawContext (2D API + CSS colors + SVG LRU cache)
│   ├── css.js                 # [NEW] CSS value parsers, var() resolver, gui.styleSheet(), reactive Proxy
│   ├── theme.js               # [NEW] gui.theme (--sys-* OS tokens, derived palette, APPEARANCECHANGED_CB)
│   ├── surface.js             # [NEW] gui.surface(), state machine, cascade, paint pipeline, auto-sizing
│   ├── widgets.js             # +dialog onAppearanceChange hook, wire theme auto-refresh
│   └── declarative.js         # +h.canvas, h.surface, style diffing in patchNode
├── index.js                   # +export canvas, surface, theme, styleSheet, reactiveStyle
├── index.d.ts                 # +TypeScript types for Canvas, DrawContext, SurfaceStyle, Theme, StyleSheet
└── test/
    ├── css.test.js            # [NEW] unit tests for CSS parser, var(), styleSheet, reactive Proxy
    ├── surface.test.js        # [NEW] headless canvas, DrawContext, theme switching, surface & h.surface tests
    └── run.sh                 # +run css.test.js and surface.test.js

examples/gui-gallery/
├── app.js                     # +7th tab: Canvas & Surface
└── tabs/
    └── surface.js             # [NEW] interactive demo: styled buttons, chips, cards, sparkline, Light/Dark

docs/
├── gui-widgets.md             # +canvas, surface, theme, styleSheet reference sections
└── gui-plugin.md              # +brief mention + cross-link to canvas & surface
```

---

## 2. Work Packages

### WP1 — C Shim Extensions & `lib/binding.js`

1. **`shim/gui_shim.h` & `shim/gui_shim.c`:**
   - Extend `GuiPending` with `int32_t arg3, arg4` and update `GuiDispatch` signature to accept `(target, callback, msg, arg1, arg2, arg3, arg4)`.
   - Add `GUI_CB_BUTTON = 10`, `GUI_CB_MOTION = 11`, `GUI_CB_WHEEL = 12` trampolines:
     - Helper `gui_pack_status(const char* s)` packing IUP's `status` string (`iup_isshift`, `iup_iscontrol`, `iup_isalt`, `iup_issys`, `iup_isdouble`, `iup_isbutton1..3`) into a fixed bitmask (`uint32_t`).
     - In `gui_enqueue` for `GUI_CB_MOTION`: if queue is non-empty and the last entry has matching `target` + `"MOTION_CB"`, overwrite `(arg1, arg2, arg3)` in place to coalesce rapid mouse moves.
   - Add 3 exported `ONDE_GUI_EXPORT` draw helpers:
     - `gui_draw_linear_gradient_stops(...)`
     - `gui_draw_radial_gradient_stops(...)`
     - `gui_draw_rgba(...)` (allocates `IupImageRGBA`, assigns a unique scratch handle name, calls `IupDrawImage`, clears handle & calls `IupDestroy`, avoiding handle table leaks).
2. **`lib/binding.js`:**
   - Update `GuiDispatch` `ffi.Callback` signature to 7 arguments.
   - Bind `IupCanvas`, `IupImageRGBA`, `IupSetHandle`, `IupSetGlobal`, `IupGetGlobal`, `IupDraw*` (from `iupdraw.h`), and the 3 `gui_draw_*` shim helpers.
   - Rebuild `libonde_gui.dylib` via `./packages/gui-iup/scripts/build.sh` and verify existing 4 test suites stay green.

### WP2 — Low-Level 2D Canvas (`lib/canvas.js` + `lib/events.js`)

1. **`lib/events.js`:**
   - Update `handleDispatchedEvent` for `(target, cb, msg, arg1, arg2, arg3, arg4)`.
   - Register canonical event mappings for `canvas`:
     - `onDraw` (`ACTION`, `GUI_CB_VOID`)
     - `onResize` (`RESIZE_CB`, `GUI_CB_INT2` → `ev.width`, `ev.height`)
     - `onPointerDown` / `onPointerUp` / `onButton` (`BUTTON_CB`, `GUI_CB_BUTTON` → `ev.x`, `ev.y`, `ev.button`, `ev.pressed`, `ev.doubleClick`, `ev.shift`, `ev.ctrl`, `ev.alt`, `ev.meta`)
     - `onPointerMove` (`MOTION_CB`, `GUI_CB_MOTION` → `ev.x`, `ev.y`, modifiers)
     - `onPointerEnter` (`ENTERWINDOW_CB`, `GUI_CB_VOID`)
     - `onPointerLeave` (`LEAVEWINDOW_CB`, `GUI_CB_VOID`)
     - `onWheel` (`WHEEL_CB`, `GUI_CB_WHEEL` → `ev.delta`, `ev.x`, `ev.y`, modifiers)
     - `onFocus` (`GETFOCUS_CB`, `GUI_CB_VOID`) / `onBlur` (`KILLFOCUS_CB`, `GUI_CB_VOID`)
     - `onKey` (`K_ANY`, `GUI_CB_INT` → `ev.key`)
   - Register `onAppearanceChange` (`APPEARANCECHANGED_CB`, `GUI_CB_INT` → `ev.dark`) on `dialog`.
2. **`lib/canvas.js`:**
   - Implement `DrawContext` wrapping a canvas handle inside `IupDrawBegin` / `IupDrawEnd` (`try/finally` guarded):
     - Reusable `Int32Array(4)` scratch buffers for `IupDrawGetSize` / `IupDrawGetTextSize` / `IupDrawGetTextMetrics` / `IupDrawPathGetBounds`.
     - Bounded LRU cache (256 entries) for `IupDrawPathCreate` + `IupDrawPathSetSvg` paths (cleaned up on `gui.close()`).
     - Full 2D API: fills, strokes, rounded rects, ellipses, arcs, lines, linear/radial multi-stop gradients, clipping, transforms, opacity layers, SVG paths (with optional `viewBox` + target box fitting), text & metrics, focus rect, `blitRGBA`.
   - Implement `gui.canvas(options?)`:
     - Defaults `BORDER="NO"`, `BGCOLOR=null` (inherits parent), `EXPAND="NO"`, `CANFOCUS` configurable.
     - Coalesced `canvas.redraw()` via `queueMicrotask` (guarded against destroyed/unmapped handles).
     - `onDraw(g, ev)` invoked on native `ACTION` and on `canvas.redraw()`.
     - Support splitting `onPointerDown` and `onPointerUp` cleanly over IUP's single `BUTTON_CB`.

### WP3 — CSS Subset Engine & Live OS Theme (`lib/css.js`, `lib/theme.js`)

1. **`lib/css.js`:**
   - **Color parser:** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, `rgba(...)`, `transparent`, common named colors (`white`, `black`, `red`, etc.) → `{ r, g, b, a }` + formatter to IUP `"R G B"` / `"R G B A"`.
   - **Color math utilities:** relative luminance + WCAG contrast picker (for `--sys-accent-fg`), lighten/darken/mix/withAlpha helpers (for derived `--sys-*` tokens).
   - **Value parsers:**
     - `background`: solid color, `linear-gradient([angle|to dir], stop1, stop2, ...)`, `radial-gradient(stop1, stop2, ...)`
     - `border` / `outline`: `"<width>px <style> <color>"`
     - `padding`: 1/2/4-value CSS shorthand or number or array
     - `borderRadius`: number, `"<n>px"`, `"50%"` (resolved against `min(w, h) / 2`)
     - `font` properties → IUP font string (`"Family, Bold Italic Size"`)
     - `cursor`: CSS cursor → IUP `CURSOR` (`pointer` → `HAND`, `default` → `ARROW`, `text` → `IBEAM`, `move` → `MOVE`, `crosshair` → `CROSS`, `not-allowed` → `NO`)
   - **`var(--name, fallback)` resolver:** recursive substitution across arbitrary value strings (including inside shorthands & gradients) with a visited-set cycle guard.
   - **`gui.styleSheet(cssText)`:**
     - Strips `/* ... */` comments.
     - Parses top-level `:root { ... }`, `@media (prefers-color-scheme: dark|light) { ... }`, and single-element `surface` / `#name` / `.class` / `:pseudo` rules (strictly scoped to `surface` widgets).
     - Pre-normalizes property names (kebab-case → camelCase) and pre-splits selector `#id`, `.class` sets, and `:pseudo` sets with standard CSS specificity (`#id` > `.class` > `surface`).
   - **Reactive CSS-in-JS `Proxy` (`createReactiveStyle(initial, onMutate)` & `gui.reactiveStyle(obj)`):**
     - Deep-wraps the top-level style object and any pseudo-state sub-objects (`":hover"`, `":active"`, `":checked"`, `":focus"`, `":disabled"`, `":checked:hover"`, etc.).
     - Intercepts `set` and `deleteProperty`, normalizes kebab/camel keys, avoids spurious notifications when `Object.is(prev, next)`, and triggers subscribers (coalesced via `queueMicrotask`).
     - Supports `gui.reactiveStyle(obj)` with internal subscriber `Set` so multiple surfaces can share one live reactive style object.
2. **`lib/theme.js`:**
   - Reads IUP globals (`DLGBGCOLOR`, `DLGFGCOLOR`, `TXTBGCOLOR`, `TXTFGCOLOR`, `TXTHLCOLOR`, `ACCENTCOLOR`, `ERRORCOLOR`, `LINKFGCOLOR`, `DEFAULTFONTFACE`, `DEFAULTFONTSIZE`, `DARKMODE`) into the `--sys-*` table and derives `--sys-accent-fg`, `--sys-accent-hover`, `--sys-accent-active`, `--sys-muted-fg`, `--sys-border`, `--sys-border-strong`, `--sys-hover-bg`, `--sys-active-bg`, `--sys-focus-ring`, `--sys-radius`.
   - Manages global `StyleSheet` list (`use` / `unuse` / `addCss` / `addCssFile`), app var overrides (`setVars` / `clearVars`), `appearance` getter/setter (`"system" | "light" | "dark"`), `isDark`, `getVar(name)`, and `onChange(fn)` listeners.
   - Coalesces all theme-driven surface repaints into a single microtask flush.
   - Hooked into `dialog` creation in `lib/widgets.js` so `APPEARANCECHANGED_CB` automatically calls `theme.refresh()`.

### WP4 — Reactive `surface` Widget (`lib/surface.js`, `lib/declarative.js`, `index.d.ts`)

1. **`lib/surface.js`:**
   - Built directly on `gui.canvas`.
   - Auto-subscribes to `gui.theme` on creation and unsubscribes on `destroy()`.
   - Wraps per-widget `style` in a reactive Proxy (`el.style.background = ...`, `el.style[":hover"].background = ...`) while keeping plain input objects isolated per widget and honoring `gui.reactiveStyle()` shared objects.
   - Tracks interaction state (`hover`, `active`, `focused`, `checked`, `disabled`), keyboard activation (`Space` / `Enter` when focused), pointer press-inside / release-inside click semantics, and cursor syncing from resolved CSS `cursor`.
   - Implements the 8-step paint pipeline (parent bg → opacity layer → bg/gradient clipped to radius → border → icon + text layout → `onPaint(g, info)` → focus outline → restore).
   - Implements auto-sizing when `size` and CSS `width`/`height` are omitted, recalculating when `text`, `icon`, `padding`, `fontSize`, or `borderWidth` change.
   - Exposes typed properties on the `surface` element: `name`, `text`, `icon`, `style`, `className`, `styleSheet`, `checkable`, `checked`, `disabled`, `canFocus`, `onClick`, `onChange`, `onPaint`, plus `redraw()`.
2. **`lib/declarative.js`, `index.js`, `index.d.ts`:**
   - Add `h.canvas` and `h.surface` (supporting both `h.surface(props)` and `h.surface(text, props)` shorthand).
   - Add structural style diffing in `patchNode` for `surface` so unchanged style objects during parent MVU re-renders do not trigger unnecessary repaints.
   - Export `canvas`, `surface`, `theme`, `styleSheet`, `reactiveStyle` from `index.js` and add complete JSDoc / TypeScript definitions in `index.d.ts`.

### WP5 — Tests, Gallery Demo Tab & Documentation

1. **Tests (`packages/gui-iup/test/`):**
   - `css.test.js`: color parsing, gradients, shorthands, `var()` resolution + fallback + cycle detection, `gui.styleSheet()` (`:root`, `@media`, compound selectors), reactive `Proxy` coalescing and `gui.reactiveStyle()` fan-out.
   - `surface.test.js`: headless `gui.canvas` paint & error recovery, `measureText`, SVG path drawing, `blitRGBA`, `gui.surface` auto-sizing, `surface.style` reactive mutation, `gui.theme.appearance` switching (`"dark"` ↔ `"light"`), and MVU `h.surface` mount/patch/destroy.
   - Wire both into `test/run.sh`, rebuild & repack `@onde/gui-iup`, and run the full test suite.
2. **Widget Gallery Tab (`examples/gui-gallery/tabs/surface.js`):**
   - Add Tab 7 (**Canvas & Surface**) demonstrating:
     - OS-themed primary/secondary/danger/pill buttons using `var(--sys-*)`
     - SVG icon buttons & toggle chips using `gui.styleSheet(...)`
     - Live Light / Dark / System appearance switcher (`gui.theme.appearance`)
     - Reactive `surface.style` live color/radius customizer
     - Custom `onPaint` controls (interactive toggle switch + animated/live sparkline card)
     - Raw `h.canvas` interactive drawing pad / gradient showcase
3. **Documentation:**
   - Document `canvas`, `DrawContext`, `surface`, `theme`, `styleSheet`, and `reactiveStyle` (including the supported CSS subset table and `--sys-*` variable table) in `docs/gui-widgets.md` and link from `docs/gui-plugin.md`.

---

## 3. Acceptance Criteria

- [ ] `packages/gui-iup/test/run.sh` passes all suites (existing 4 + new `css.test.js` and `surface.test.js`).
- [ ] `libonde_gui.dylib` builds cleanly with zero warnings and zero new external link dependencies.
- [ ] `surface.style.background = "..."` and `surface.style[":hover"].background = "..."` repaint reactively with microtask coalescing.
- [ ] `gui.styleSheet(...)` parses `:root`, `@media (prefers-color-scheme: dark|light)`, and `.class:pseudo` rules cleanly.
- [ ] Toggling `gui.theme.appearance` (`"light"` / `"dark"` / `"system"`) or switching macOS Dark Mode updates `--sys-*` variables and repaints mounted surfaces immediately.
- [ ] `examples/gui-gallery` Tab 7 runs smoothly on macOS with crisp HiDPI rendering and zero idle CPU overhead.
