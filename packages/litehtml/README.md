# `@onde/litehtml`

Native HTML rendering for [onde](https://github.com/Anson2251/onde) plugins. The plugin accepts an
HTML string and returns straight-alpha RGBA frames that `@onde/gui-iup` can draw with
`DrawContext.blitRGBA()`, or encodes directly to PNG image bytes for static image exports.

The plugin renders **HTML only**. Markdown parsing, remark, sanitising and document themes belong
to the application that produces the HTML.

## Install and load

```sh
./packages/litehtml/scripts/pack.sh --build
```

Install the resulting `dist/plugins/onde-litehtml-0.1.0-<target>.tar.zst` with `tuckbox plugin add`,
then:

```js
const litehtml = require("onde:plugin/@onde/litehtml");

const doc = litehtml.createDocument(
    "<style>body { margin: 0; padding: 18px; background: #fffdf8; color: #18202c }</style>" +
        "<h1>Hello</h1><p>This is <a href=\"https://example.com\">HTML</a>.</p>",
);

const frame = doc.render({
    width: 420,
    height: 300,
    scrollTop: 0,
    scale: 1,
});

// frame.pixels is straight-alpha RGBA, pixelWidth × pixelHeight × 4 bytes.
console.log(frame.contentHeight, frame.pixelWidth, frame.pixelHeight);
console.log(doc.click(30, 80)); // URL or null
doc.dispose();
```

Render HTML to a PNG image without creating a persistent document:

```js
const fs = require("node:fs");
const litehtml = require("onde:plugin/@onde/litehtml");

const html =
    "<style>body { background: #fffdf8; color: #18202c; padding: 16px }</style>" +
    "<h1>HTML as an image</h1>";

// No height => the complete laid-out document. Pass height for a viewport crop.
const png = litehtml.renderToPng(html, { width: 420, scale: 2 });
fs.writeFileSync("preview.png", png);
```

`doc.renderPng(options)` does the same on an existing document. It returns a `Uint8Array`
containing an 8-bit RGBA PNG. Full-page export first measures the document at the requested logical
width, then rasterizes one image at the content height (so a long page has a correspondingly tall
image). Pass `height` without `fullPage: true` for a viewport image, or set `fullPage: true` to
force full-page output. PNG compression is performed natively in Rust against the renderer's
straight-alpha buffer; the JavaScript layer only returns the encoded bytes.

For presentation, draw the frame in a `h.surface`:

```js
onPaint(g, info) {
    const scale = gui.devicePixelRatio();
    const frame = doc.render({
        width: info.width,
        height: info.height,
        scrollTop,
        scale,
    });
    g.blitRGBA(frame.pixels, 0, 0, info.width, info.height, frame.pixelWidth, frame.pixelHeight);
}
```

## API

- `createDocument(html, { baseUrl? }) -> NativeDocument`
- `renderToPng(html, { width, height?, scale?, scrollTop?, fullPage?, baseUrl? }) -> Uint8Array`
- `doc.setHtml(html)`
- `doc.render({ width, height, scrollTop?, scale? }) -> Frame`
- `doc.renderPng({ width, height?, scale?, scrollTop?, fullPage? }) -> Uint8Array`
- `doc.click(x, y) -> string | null`
- `doc.mouseDown(x, y, modifiers?) -> boolean`
- `doc.mouseUp(x, y, modifiers?) -> string | null`
- `doc.doubleClick(x, y, modifiers?) -> boolean`
- `doc.selectLine(x, y) -> boolean`
- `doc.selectAll() -> boolean`
- `doc.clearSelection() -> boolean`
- `doc.selectionText() -> string`
- `doc.hover(x, y) -> string`
- `doc.dispose()` / `doc[Symbol.dispose]()`

`Frame.pixels` is a borrowed view valid until the next `render`, `setHtml` or `dispose` on the same
document. Copy it if you need to retain it. `scrollTop` in the result is the clamped value.

LiteHTML's built-in word-range selection is exposed through the pointer gesture methods. Pass the
same `x`/`y` coordinates used by `click` (the last rendered viewport, logical pixels). An optional
numeric `modifiers` mask is exported as `MouseModifier` (`None: 0`, `Shift: 1`, `Ctrl: 2`):

```js
doc.mouseDown(20, 42);          // start selecting at a word
doc.hover(150, 42);             // dragging updates the selection range
doc.mouseUp(150, 42);           // returns an activated link URL, or null
const text = doc.selectionText();
doc.selectAll();                // or clearSelection()
```

Call `doc.doubleClick(x, y, modifiers?)` right after a `mouseDown` on the same point to select the
word under the pointer. For a triple click, call `doc.selectLine(x, y)` after `mouseDown` to
select the whole visual line under the pointer. Section 5.4 of the LiteHTML specification defines
the complete gesture and return-value contract; `doc.click` remains a convenience click that does
not leave a selection.

## Default master CSS

The plugin appends its own [master.css](master.css) to LiteHTML's built-in user-agent stylesheet.
It provides default interaction cursors: text blocks use `cursor: text` and links use
`cursor: pointer`. Document CSS can still override these. `doc.hover(x, y)` returns the computed
cursor (`"text"`, `"pointer"`, etc.); the surface/container applies that value to its native cursor.

## Build

`scripts/build.sh` fetches LiteHTML at the pinned commit, builds it as a static C++17 library,
compiles the C ABI adapter and Rust tiny-skia/cosmic-text renderer, and copies the dylib to
`lib/`. `scripts/pack.sh` stages and packs the runtime files with `tuckbox plugin pack`.

The first target is macOS arm64. A document is single-thread-affine and is explicitly disposed; it
is not finalized by JavaScript garbage collection. Under `--permission`, loading the native dylib
requires `ffi.load`.

## HTML/CSS subset

Supported: text with shaping, weights and italics, underlined/struck text; backgrounds with solid
fills and border radii; solid borders; list markers; tables; linear/radial gradients; clipping.
Remote images, scripts, forms, animation, web fonts and other browser-only features are not part
of the initial renderer. CSS is supplied in the HTML (for example a `<style>` block).
