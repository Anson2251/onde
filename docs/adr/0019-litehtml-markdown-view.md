# ADR-0019: Native HTML View with LiteHTML and a remark Markdown Layer

- Status: **accepted (2026-12-14)**.
- Date: 2026-12-14
- Related: [0012 plugins](0012-plugins.md), [0017 GUI plugin](0017-gui-plugin.md),
  [0018 canvas and surface](0018-gui-canvas-and-surface.md),
  [LiteHTML plugin specification](../spec/litehtml.md),
  [surface reference](../reference/gui/surface.md)

## 1. Context

Native applications currently display Markdown through IUP's `MARKDOWNVALUE` text formatting.
That path is convenient, but it is a text control rather than a document renderer: it has no
clickable links, its table support is a simple grid conversion, and its typography is tied to the
text widget rather than a document stylesheet. A long-form reference pane is the first concrete
case: its guides contain prose, code spans, block quotes, lists, and wide GFM tables with inline
breaks and `<datatype>` annotations.

The problem has two independent halves:

- **Markdown → HTML** is a JavaScript parsing problem. remark parses Markdown into an AST and,
  with its GFM and HTML extensions, can turn trusted local Markdown (including GFM tables and
  inline `<br>` tags) into an HTML document without embedding a browser.
- **HTML → pixels** is a native rendering problem. LiteHTML is a small C++ HTML/CSS layout
  engine. It computes block, inline, table, flex and grid layout but deliberately leaves drawing
  to a `document_container`. A caller supplies text shaping, images and rasterization.

`@onde/gui-iup` already exposes the presentation primitive: a self-drawn `surface` whose
`DrawContext.blitRGBA()` accepts an RGBA image. ADR-0018 explicitly left room for a pixel-buffer
renderer above that primitive. What is missing is an HTML renderer that produces those pixels.

**These two halves have different owners.** The LiteHTML plugin should render HTML and nothing
else. Markdown syntax, remark plugins, GFM, sanitisation and document styling belong to the
JavaScript Markdown layer used by a view, not inside the renderer plugin. Keeping that boundary
also keeps the plugin reusable for any HTML, not only documents generated from Markdown.

## 2. Options Considered

| # | Approach | What it buys | What it costs |
| --- | --- | --- | --- |
| A | **Keep IUP `MARKDOWNVALUE` and improve its stylesheet** | Smallest change | Still not a document engine; no link hit-testing or real table layout |
| B | **Embed a system web view (`WKWebView`/WebView2/WebKitGTK)** | Broad HTML/CSS support | Heavy process/object graph, JavaScript-enabled browser surface, a second UI toolkit |
| C | **Separate concerns: a `@onde/litehtml` plugin that accepts HTML and returns RGBA frames, plus a JavaScript remark layer that turns Markdown into complete HTML for that plugin** | Each half is small and independently reusable; Markdown features are JS-testable; HTML rendering does not know about Markdown; presentation reuses `gui.surface`; no core runtime or IUP ABI change | New first-party HTML plugin with a native artifact; a deliberately limited HTML/CSS subset; text shaping and tables need visual verification |
| D | **Put remark, Markdown themes and HTML rendering in one plugin** | One install for Markdown docs | Couples a generic HTML renderer to Markdown and a remark bundle; two unrelated APIs and dependency graphs in one package |
| E | **A pure-JavaScript HTML renderer drawing through `gui.canvas`** | No native renderer artifact | Reimplements line breaking, shaping, tables and CSS in JavaScript; slow and fragile |

## 3. Decision

**Adopt Option C.** Add `@onde/litehtml`, a separate first-party `onde-plugin/1` package that
accepts **HTML only** and renders it to an RGBA frame. The native HTML renderer never parses
Markdown, never imports remark and never chooses a document theme.

A Markdown view composes two layers itself:

```text
Markdown source
    │  remark in application JavaScript (outside @onde/litehtml)
    ▼
self-contained HTML + document CSS
    │  @onde/litehtml — LiteHTML layout + tiny-skia/cosmic-text rasterization
    ▼
straight-alpha RGBA frame
    │  gui.surface → DrawContext.blitRGBA()
    ▼
the native docs pane (and other HTML views)
```

The plugin does **not** add an HTML widget to `@onde/gui-iup`, does **not** change `onde`'s core,
and does **not** require an application to replace its MVU structure. The docs view creates a
native document, paints its current frame through an ordinary `h.surface`, forwards wheel and
click events, and calls `dispose()` when the view goes away.

### 3.1 Markdown layer (application-owned JavaScript)

The docs view owns a small JavaScript Markdown helper. It uses the remark ecosystem:
`unified`, `remark-parse`, `remark-gfm`, `remark-rehype`, `rehype-raw`, `rehype-sanitize` and
`rehype-stringify`. GFM tables and inline HTML are required by representative reference guides (`<br>`
and `<datatype>` occur in the source). Raw HTML is parsed only to preserve that inert inline
formatting; the sanitizer removes scripts, event-handler attributes and unsafe URL schemes.

The helper produces a complete HTML document string. It adds a charset declaration, optional
style rules and a caller-selected light/dark stylesheet. Those stylesheet choices live here, not
in the renderer. The remark packages are bundled by the application/helper build (or installed as
normal application dependencies); they are **not** dependencies of `@onde/litehtml`.

The reference helper exposes the equivalent of:

```js
markdownToHtml(markdown);                 // sanitized HTML fragment
markdownDocument(markdown, { theme });     // complete HTML document with CSS
```

These are application-level functions, not exports of the LiteHTML plugin. `theme` is
application CSS.

### 3.2 LiteHTML HTML renderer and C ABI

`@onde/litehtml` is the HTML-only plugin. Its JavaScript API takes an HTML string, a base URL and
render dimensions; it does not read Markdown or choose styles.

The native layout engine is the current upstream [litehtml/litehtml] source, pinned to a commit in
the build script rather than copied into the repository by hand. A small C++17 adapter implements
LiteHTML's `document_container` and exposes a narrow `extern "C"` ABI. The adapter converts
LiteHTML geometry, colours, clipping regions and font descriptions to fixed-width C values; C++
types, `std::string` and `std::shared_ptr` never cross the ABI.

Only the document lifecycle, render request, frame inspection, pointer hit-testing and error text
belong to the public C ABI. The callback between the adapter and the rasterizer is an internal
ABI, not part of the plugin contract. The adapter is compiled into the same shared library as the
renderer; there is no runtime download of LiteHTML.

### 3.3 Rasterizer

Rasterization is written in Rust and uses **tiny-skia** for premultiplied RGBA drawing and
**cosmic-text** for font discovery, shaping and glyph rasterization. The renderer maintains the
pixel buffer, font handles and glyph cache for one document. It implements the primitives the
adapter requests: solid rectangles and rounded backgrounds, borders, text with underline and
strikethrough, list markers, and basic linear/radial gradients. The output buffer is converted
from tiny-skia's premultiplied representation to straight-alpha RGBA before the frame is exposed,
so it can be passed directly to `DrawContext.blitRGBA()`.

The renderer lays out the full document at a logical width, then rasterizes only the requested
viewport and vertical offset. The document's full content height is returned for scrolling; a
long document never allocates a pixel buffer as tall as its full height. The initial target is
macOS arm64 (matching the current `@onde/gui-iup` target), with the C ABI and Rust renderer kept
portable for later targets.

### 3.4 JavaScript document API

`@onde/litehtml` exports a small, HTML-only API:

```js
const litehtml = require("@onde/litehtml");

const doc = litehtml.createDocument(
    "<style>h1 { color: #2563eb }</style><h1>Hello</h1>",
);
const frame = doc.render({
    width: 420,
    height: 360,
    scrollTop: 0,
    scale: 1,
});

// frame.pixels is straight-alpha RGBA, pixelWidth × pixelHeight.
const url = doc.click(x, y);   // link URL, or null
doc.dispose();
```

`createDocument` takes an HTML string and optional `baseUrl`. `render` returns the viewport pixels
and layout measurements (`contentWidth`, `contentHeight`, `scrollTop`, `pixelWidth`,
`pixelHeight`, `width`, `height`). `click` maps surface-local coordinates to the last rendered
document and returns a link target without opening it. `setHtml` replaces the source; `dispose`
(and `Symbol.dispose`) releases the native document. It is single-thread-affine and is not freed
by a garbage collector.

The same HTML renderer also serves non-GUI image export: `renderToPng(html, options)` and
`doc.renderPng(options)` encode a viewport or the complete page as an 8-bit RGBA PNG. The `png`
crate runs inside the Rust renderer against its RGBA buffer, so no JavaScript-side compression is
involved. Image scale follows the same logical-to-physical rule as frames, so a 2× full-page image
is suitable for documentation assets and screenshots. This path uses no GUI plugin and no network
resources.

There is no `markdownToHtml`, `createMarkdownDocument`, theme option or Markdown dependency in
`@onde/litehtml`.

### 3.5 Presentation and replacing the Markdown view

The existing `gui.surface` API is sufficient:

- `onPaint(g, info)` calls `doc.render({ width: info.width, height: info.height, scrollTop })`,
  then `g.blitRGBA(frame.pixels, 0, 0, info.width, info.height, frame.pixelWidth, frame.pixelHeight)`.
- `onWheel` adjusts `scrollTop` by a line/page increment and invokes `redraw()`.
- `onClick` calls `doc.click(ev.x, ev.y)`. A returned URL goes to the application's link handler;
  the renderer does not navigate or open a browser.
- A document switch calls `setHtml` with HTML regenerated by the remark helper and resets scroll.
- A theme switch regenerates the styled HTML document through the remark helper; the renderer is
  unchanged.

The reference replacement is a Markdown docs pane. It replaces `MARKDOWNVALUE` ownership in
the view with the application's remark helper → `@onde/litehtml` → `h.surface` stack. The
old `MARKDOWNVALUE` documentation and fallback remain for applications that still use IUP's text
formatter; this ADR does not remove that API.

## 4. Consequences

- The boundary is explicit: remark produces HTML strings; `@onde/litehtml` maps HTML strings to
  RGBA frames. Neither side imports the other's implementation.
- Markdown parsing and HTML sanitizing become ordinary JavaScript tests in the Markdown layer.
  HTML geometry and pixel output become native plugin tests. The integration is its own test.
- The plugin keeps a small dependency footprint: LiteHTML + tiny-skia/cosmic-text. Remark and
  document CSS do not ship in `@onde/litehtml`.
- Native HTML is intentionally not a browser: no JavaScript, forms, remote images, animations,
  network access or web fonts. Unsupported CSS degrades to LiteHTML's block/inline layout.
- `@onde/litehtml` requires `ffi.load` under `--permission`, exactly like any other plugin with a
  native library. Markdown parsing stays in JavaScript and needs no capability.
- The plugin has a narrow, replaceable ABI. If TinySkia is replaced later, only the rasterizer
  changes; if the layout engine advances, the pinned source and adapter are rebuilt together.

[LiteHTML plugin specification](../spec/litehtml.md) defines the exact package layout, HTML-only
public API, native ABI, rendering invariants and verification gates. It is a draft until the
implementation lands.

[litehtml/litehtml]: https://github.com/litehtml/litehtml
