# Canvas, Surface, HTML View, CSS Subset & Live Theme (`@onde/gui-iup`)

Covers **`canvas`**, **`surface`**, **`htmlview`**, **`gui.theme`**, **`gui.styleSheet`**, and
**`gui.reactiveStyle`** as demonstrated in Tab 7 (*Canvas & Surface*) of
[examples/gui-gallery/tabs/surface.js](../../../examples/gui-gallery/tabs/surface.js).

> [← Menus, Dialogs & System](system.md) · [GUI Reference Home](README.md) · [Normative Spec (`Onde-CSS-1` & ABI)](../../spec/gui-surface.md)

---

## `canvas`

Low-level HiDPI 2D vector, SVG path, and RGBA pixel drawing surface backed by `IupCanvas` and
IUP 4.1.0's `IupDraw*` offscreen buffer.

- **Declarative:** `h.canvas(props?)`
- **Imperative:** `gui.canvas(options?)`

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `border` | `boolean` | `false` | Draw native 1px border. |
| `transparent` | `boolean` | `false` | Clear backing buffer to transparent on `IupDrawBegin` and alpha-composite over parent cards/frames/tabs. |
| `canFocus` | `boolean` | `false` | Allow keyboard focus. |
| `cursor` | `"default" \| "pointer" \| "text" \| "move" \| "crosshair" \| "not-allowed"` | `"default"` | Mouse cursor keyword. |
| `onDraw` | `(g: DrawContext, ev: { target, width, height }) => void` | — | Paint callback; `IupDrawBegin`/`IupDrawEnd` are balanced automatically via `try/finally`. |
| `onPointerDown` / `onPointerUp` / `onButton` / `onPointerMove` / `onWheel` / `onPointerEnter` / `onPointerLeave` / `onResize` / `onFocus` / `onBlur` / `onKey` | handlers | — | See [Unified Event Table](README.md#unified-event-object-reference). |

**`CanvasElement` methods:** `el.redraw()` (coalesced microtask repaint), `el.paintNow()` (synchronous repaint), `el.measureText(text, font?)`.

**`DrawContext` (`g`) methods & state:**
- State: `fillStyle`, `strokeStyle`, `lineWidth`, `lineStyle` (`"solid" | "dashed" | "dotted"`), `font`, `textAlign` (`"left" | "center" | "right"`).
- Drawing: `clearParent()`, `clear(color)`, `save()`, `restore()`, `saveLayer(opacity)`, `translate(tx, ty)`, `scale(sx, sy)`, `rotate(deg)`, `resetTransform()`, `clipRect(x, y, w, h)`, `clipRoundRect(x, y, w, h, r)`, `resetClip()`, `line(x1, y1, x2, y2)`, `fillRect`, `strokeRect`, `fillRoundRect`, `strokeRoundRect`, `fillEllipse`, `strokeEllipse`, `arc(x, y, w, h, a1, a2, fill?)`, `linearGradient(x, y, w, h, cssAngleDeg, stops)`, `radialGradient(cx, cy, r, stops)`, `fillSvgPath(d, opts?)`, `strokeSvgPath(d, opts?)`, `fillText(text, x, y, w?, h?)`, `measureText(text, font?)`, `textMetrics(font?)`, `focusRect(x, y, w, h)`, `blitRGBA(pixels, x, y, w, h, imgW?, imgH?, options?)` (`options?.premultiplied` skips straight-alpha conversion on supported backends).

```js
// Declarative
h.canvas({
    size: "240x140",
    cursor: "crosshair",
    onPointerDown: (ev) => ev.button === 1 && ctx.send({ type: "dot", x: ev.x, y: ev.y }),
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
    transparent: true,
    onDraw(g, ev) {
        g.fillStyle = "#2563eb";
        g.fillRoundRect(4, 4, ev.width - 8, ev.height - 8, 10);
    },
});
pad.redraw(); // coalesced microtask repaint
```

---

## `surface`

Reactive CSS-styled self-drawn leaf control layered over `canvas` with `transparent: true` enabled
automatically (rounded corners and semi-transparent fills blend seamlessly over `frame` cards,
`tabs` panes, and dialogs).

- **Declarative:** `h.surface(text?, props?)` or `h.surface(props?)`
- **Imperative:** `gui.surface(text?, options?)` or `gui.surface(options?)`

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `name` | `string` | `""` | Matched by `#name` CSS selectors (also sets IUP `NAME`). |
| `className` | `string` | `""` | Space-separated classes matched by `.class` CSS selectors. |
| `styleSheet` | `StyleSheet \| null` | `null` | Optional local stylesheet from `gui.styleSheet()`. |
| `style` | `SurfaceStyle \| string \| Array` | `{}` | Reactive CSS-in-JS object, shared `gui.reactiveStyle()`, inline CSS string, or array. |
| `text` | `string` | `""` | Caption text; auto-sizes the surface when `size` / `width` / `height` are omitted. |
| `icon` | `SurfaceIcon` | `null` | **All 3 accepted forms:**<br>1. SVG path string shorthand: `"M12 2L4 20l8-4 8 4z"` (assumes `viewBox: 24, size: 16`, tinted with CSS `color`).<br>2. SVG object: `{ svg: "M...", viewBox?: 24, size?: 16, color?: "#fff" }`.<br>3. RGBA pixels: `{ rgba: Uint8Array, width: number, height: number, size?: number }`. |
| `checkable` | `boolean` | `false` | Enables toggle behavior (`:checked`). |
| `checked` | `boolean` | `false` | Checked state. |
| `disabled` | `boolean` | `false` | Activates `:disabled` and suppresses clicks/keys. |
| `canFocus` | `boolean` | `true` | Enables keyboard focus + Space/Enter activation. |
| `onClick` / `onChange` / `onPaint` | handlers | — | `onChange` receives `{ target, checked }`; `onPaint` receives `(g, info)`. |
| `onPointerDown` / `onPointerUp` / `onPointerMove` / `onWheel` / `onKey` | handlers | — | Forwarded from underlying canvas for custom interactive widgets (sliders, scrubbers). Do not attach `onPointerEnter`/`Leave`/`Focus`/`Blur` directly (managed internally by `surface` for `:hover`/`:focus`). |

`SurfaceElement` also exposes a read-only `el.state` snapshot (`{ hover, active, checked, focused, disabled }`).

**Native canvas scrollbar:** `scrollbar` selects `"none"` (default), `"vertical"`,
`"horizontal"`, or `"both"` using the underlying IUP canvas scrollbar; configure it at creation.
`scrollAutoHide`, `scrollMin`, `scrollMax`, `scrollPage`, `scrollPosition`, and `scrollLineStep`
map to the canvas scrollbar's `YAUTOHIDE`, `YMIN`, `YMAX`, `DY`, `POSY`, and `LINEY` attributes.
The numeric properties are live, so range/page/value changes update the system scrollbar.
`onScroll({ op, x, y })` reports native scrollbar moves, including while the user drags the knob.

**Controlled vs. Uncontrolled `checkable`:**
- In declarative MVU (`h.surface({ checkable: true, checked: model.on })`), `surface` is **controlled**—clicking fires `onChange({ target, checked: !model.on })` and `onClick`, and your `update()` commits the new `checked` prop on the next render.
- In imperative mode (`gui.surface({ checkable: true })`), clicking toggles `el.checked` automatically before firing `onChange`.

### Declarative vs. Imperative Usage

```js
// Declarative (GTK-style #name / .class CSS + SVG icon)
gui.theme.addCss(`
    #deploy-btn {
        background: linear-gradient(180deg, var(--sys-accent), var(--sys-accent-hover));
        color: var(--sys-accent-fg);
        border-radius: 8px;
        padding: 8px 16px;
        gap: 8px;
        font-weight: bold;
        cursor: pointer;
    }
    #deploy-btn:hover { background: var(--sys-accent-hover); }
    #deploy-btn:active { background: var(--sys-accent-active); }
`);

h.surface("Deploy", {
    name: "deploy-btn",
    icon: { svg: "M12 2L4 20l8-4 8 4z", size: 15 },
    onClick: () => ctx.send({ type: "deploy" }),
});

// Imperative (reactive Proxy on `btn.style` — mutating repaints automatically!)
const btn = gui.surface("Deploy", {
    style: {
        background: "var(--sys-accent)",
        color: "var(--sys-accent-fg)",
        borderRadius: 8,
        padding: "8px 16px",
        cursor: "pointer",
        ":hover": { background: "var(--sys-accent-hover)" },
    },
    onClick() {
        btn.style.background = "#10b981";         // coalesced into 1 repaint
        btn.style.borderRadius = "9999px";
        btn.style[":hover"].background = "#059669";
    },
});
```

### Shared Reactive Styles (`gui.reactiveStyle`)

Passing a plain object to `gui.surface({ style: obj })` clones it per widget so mutating `a.style`
never leaks to `b`. To share one reactive CSS-in-JS object across multiple surfaces, wrap it with
`gui.reactiveStyle()`:

```js
const sharedBtn = gui.reactiveStyle({
    background: "#6366f1",
    color: "#ffffff",
    borderRadius: 8,
    padding: "8px 16px",
});

const a = gui.surface("Save", { style: sharedBtn });
const b = gui.surface("Apply", { style: sharedBtn });

sharedBtn.borderRadius = "9999px"; // repaints BOTH `a` and `b` in one microtask!
```

---

## `htmlview`

Scrollable, selectable HTML viewport built on `surface` plus the optional **`@onde/litehtml`**
plugin. It paints LiteHTML frames at the display backing scale and owns wheel/keyboard scrolling,
mouse selection (including double- and triple-click), link hit-testing, hover cursors, and the
**Copy** / **Select All** context menu.

- **Declarative:** `h.htmlview(html?, props?)` or `h.htmlview(props?)`
- **Imperative:** `gui.htmlview(html?, options?)` or `gui.htmlview(options?)`

`@onde/litehtml` is a lazy optional dependency: importing or using the rest of `@onde/gui-iup`
does not require it. Calling `htmlview()` when the plugin is not installed throws an `Error`
explaining that `@onde/litehtml` must be installed and enabled.

The widget owns generic HTML and theme CSS generation. It reads the built-in `--sys-*` tokens
from `gui.theme`, injects them as CSS variables and supplies defaults for standard HTML elements:
body background/inherited foreground and sans-serif font, heading scale/margins, paragraphs,
links, selection, monospace code/pre, blockquote, lists, tables and rules. It reloads that
generated master style whenever the
system or app appearance changes without resetting `scrollTop`. Plain HTML therefore follows
Light/Dark automatically, and author CSS can use the same variables (`var(--sys-surface-fg)`,
`var(--sys-link)`, `var(--sys-border)`, …). Applications may add their own document-specific CSS
on top of these generic defaults. The injected stylesheet is marked with the
`data-iup-theme` attribute so applications can identify it.

```js
h.htmlview({
    html: model.html, // plain HTML; the widget adds theme CSS automatically
    resetKey: model.documentPath, // changes reset scrollTop to 0
    expand: "yes",
    onLink: (url) => ctx.send({ type: "link", url }),
    onSelectionChange: (hasSelection) => ctx.send({ type: "selection", hasSelection }),
    onCopy: (text) => ctx.send({ type: "copied", count: text.length }),
});
```

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `html` | `string` | `""` | HTML source. The widget injects its generated theme stylesheet. Changing HTML preserves `scrollTop` (clamped on next paint) unless `resetKey` changes. |
| `resetKey` | `unknown` | — | Changing this value resets `scrollTop` to `0`. |
| `baseUrl` | `string` | `""` | Base URL passed to LiteHTML; changing it rebuilds the loaded document. |
| `contextMenu` | `boolean` | `true` | Show the built-in Copy / Select All context menu on right-click. |
| `onLink` | `(url: string) => void` | — | Called for a click (not drag) that activates a link. |
| `onSelectionChange` | `(hasSelection: boolean, text: string) => void` | — | Fires after gestures, Select All, Clear, Escape, or HTML replacement when the selected text changes. |
| `onCopy` | `(text: string) => void` | — | Fires after the widget copies selected text to the system clipboard. |

Its default surface style is `background: var(--sys-surface)`, `border: 1px solid var(--sys-border)`,
and `padding: 0`, with no border radius. It also accepts all layout/style props of `surface`
(`style`, `expand`, `size`, `key`, `ref`, …). The widget manages `onPaint`, `onWheel`, `onKey`,
pointer handlers, and hover cursor; style the view with `surface` CSS. Painting uses the surface
content box, so `padding`, `border`, and explicitly requested `borderRadius` apply around the HTML
viewport.

`htmlview` binds a native vertical scrollbar through `surface`'s canvas scrollbar support. The
scrollbar's range, page size and position stay in sync with the document as it renders without
forcing a redundant second paint. Scrolling uses precise pixel deltas from trackpads when reported
(`ev.precise === true`) and discrete wheel steps otherwise, accumulates fractional deltas and snaps
applied scroll offsets to whole logical pixels (matching LiteHTML's `position::round()` text snap so
scrolling is wobble-free and hits the scroll-region shift fast path), paces continuous scroll
repaints to display cadence, and renders with premultiplied RGBA blitting.

**`HtmlViewElement` members and methods:**

- `html`, `baseUrl`, `resetKey`, `scrollTop`, `contextMenu` — live properties; `scrollTop` is clamped to content when a frame exists.
- `contentHeight`, `viewportHeight`, `maxScroll` — readonly geometry after a paint.
- `onLink`, `onSelectionChange`, `onCopy` — live callback getters/setters.
- `setHtml(html, { resetScroll? })`, `scrollBy(delta)`.
- `selectAll()`, `clearSelection()`, `selectionText()`, `copySelection()` (`string | null`).
- `redraw()`, `focus()`, `destroy()` — inherited from `surface` / `CanvasElement`.

The widget disposes its LiteHTML document when destroyed. Escape clears the selection. A context
menu item callback runs normally even when the widget destroys the popup menu immediately.

---

## Live System Theme (`gui.theme`)

`gui.theme` reads OS palette globals from IUP and automatically refreshes all mounted `surface`
widgets whenever macOS/GTK/Win32 toggles Light ↔ Dark Mode (`APPEARANCECHANGED_CB`) or when your
app sets `gui.theme.appearance`:

- `gui.theme.isDark` (`boolean`, read-only)
- `gui.theme.appearance = "system" | "light" | "dark"`
- `gui.theme.getVar(name)` / `gui.theme.setVars({ "--brand": "#6366f1" })` / `gui.theme.clearVars()`
- `gui.theme.use(sheet)` / `gui.theme.unuse(sheet)`
- `gui.theme.addCss(cssText)` — parses & registers a global stylesheet (returns unregister function)
- `gui.theme.addCssFile(filePath)` — reads UTF-8 CSS via `node:fs.readFileSync` and registers it *(under `--permission`, requires `--allow-fs-read` for `filePath`)*
- `gui.theme.onChange(fn)` — subscribe to appearance/token changes (returns unsubscribe function)
- `gui.theme.refresh()` — manually re-read IUP globals and repaint surfaces (called automatically on `APPEARANCECHANGED_CB`)

### Built-In `--sys-*` Variables

| Variable | Meaning |
| --- | --- |
| `--sys-bg`, `--sys-fg` | Window background and primary foreground text |
| `--sys-surface`, `--sys-surface-fg` | Elevated surface/card/input background and text |
| `--sys-accent`, `--sys-accent-fg` | OS accent color and WCAG-contrasted text on accent |
| `--sys-accent-hover`, `--sys-accent-active` | Shaded accent colors for `:hover` and `:active` |
| `--sys-selection`, `--sys-link`, `--sys-danger` | Selection highlight, link, and system error/red color |
| `--sys-muted-fg` | Secondary / muted foreground text |
| `--sys-border`, `--sys-border-strong` | Subtle and strong alpha-blended borders |
| `--sys-hover-bg`, `--sys-active-bg` | Translucent neutral hover and active fills |
| `--sys-focus-ring` | Translucent focus outline color |
| `--sys-font-family`, `--sys-font-size`, `--sys-radius` | Native UI font family, size (`"13px"`), and default radius (`"6px"`) |

---

## CSS Subset (`Onde-CSS-1`): Supported vs. Unsupported

CSS rules apply **strictly to `surface` widgets** (never to native OS controls like `button` or
`text`).

### Supported
- **Selectors:** `:root`, `surface`, `#name`, `.class`, `.a.b`, `:hover`, `:active`, `:checked`, `:focus`, `:disabled`, compounds (`#id.a:checked:hover`), comma lists, `@media (prefers-color-scheme: dark|light)`, `/* comments */`.
- **Values & Variables:** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `transparent`, `currentColor`, basic named colors, `linear-gradient(...)`, `radial-gradient(...)`, `var(--name)` and nested `var(--name, fallback)` with cycle guard.
- **Properties:** `background`, `backgroundColor`, `color`, `opacity`, `border` (`Width`/`Style`/`Color`), `borderRadius` (single value only; `"50%"` / `"9999px"` for pills), `outline` (`Width`/`Style`/`Color`; `outlineOffset` is parsed but not yet applied during paint), `padding` (`Top`/`Right`/`Bottom`/`Left`), `width`, `height`, `minWidth`, `minHeight`, `fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `textAlign`, `flexDirection`, `justifyContent`, `alignItems`, `gap`, `cursor`, and custom `--*` variables.

### Explicitly Unsupported (Will Be Ignored)
- **Selectors & combinators:** universal `*`, descendant/child/sibling combinators (`.a .b`, `.a > .b`, `.a + .b`), attribute selectors (`[disabled]`), structural pseudo-classes (`:nth-child()`, `:first-child`, `:not()`), pseudo-elements (`::before`, `::after`), tag names other than `surface`.
- **At-rules, units & functions:** `@keyframes`, `@import`, `@font-face`, `@media (min-width: ...)`, `em`/`rem`/`vh`/`vw` units (only `px` and unitless numbers are supported, plus `%` on `borderRadius` and gradient stops), `calc()`, `min()`, `max()`, `clamp()`, `!important`.
- **Gradient & shorthand nuances:** `radial-gradient()` accepts only color stops (shape/position keywords like `circle at center` fail to parse); `borderRadius` takes a single value (no 4-corner syntax); `background` always takes precedence over `backgroundColor` regardless of selector specificity (e.g., use `background:` in `:hover` when the base rule uses `background: linear-gradient(...)`).
- **Visual/layout properties:** `box-shadow`, `filter` / `backdrop-filter`, `transform`, `transition` / `animation`, `display`, `position`, `z-index`, `margin`, `grid-*`, `overflow`.

### Important Error-Handling Difference (JS Props vs. CSS)
- **JS widget properties (`GuiElement`):** Writing an unknown property (`btn.expnd = "yes"`) or invalid enum (`expand: "horizontl"`) **throws a `TypeError` immediately** to catch typos fast.
- **CSS declarations & selectors (`gui.styleSheet` / `style`):** Following standard CSS forward-compatibility, **unknown CSS properties, unsupported selectors, and unsupported at-rules are silently ignored** without throwing. If a CSS rule has no visible effect, check it against the supported list above or test the exact selector in [gui-surface.md](../../spec/gui-surface.md).
