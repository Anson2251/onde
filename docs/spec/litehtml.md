# `@onde/litehtml` HTML Renderer Plugin Specification

- **Version:** 0.1 (Draft)
- **Status:** Draft (HTML rendering plugin implemented)
- **Related:** [ADR-0012 plugins](plugins.md), [ADR-0017 GUI plugin](gui-plugin.md),
  [ADR-0018 canvas and surface](gui-surface.md),
  [`@onde/gui-iup` surface reference](../reference/gui/surface.md)

---

## 1. Scope and Terminology

This specification defines **`@onde/litehtml`**: a first-party `onde-plugin/1` package that accepts
**HTML** and renders it to an RGBA frame that `@onde/gui-iup` can display through `gui.surface`.

The plugin's boundary is deliberately narrow. It accepts HTML strings from callers and returns
rendered frames. Document construction, sanitisation and application styling are outside this
specification's plugin contract; they are covered by [§3](#3-html-input-boundary).

The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are used as in RFC 2119.

| Term | Meaning |
| --- | --- |
| **HTML document** | UTF-8 HTML text, optionally containing a `<style>` block and a `<body>`, passed to `createDocument`/`setHtml`. |
| **Native document** | One native layout/rasterizer object created by `createDocument`. |
| **Frame** | The result of rendering a viewport: straight-alpha RGBA pixels plus logical and physical dimensions, content size, and clamped scroll position. |
| **Adapter** | The C++17 `litehtml::document_container` implementation and its `extern "C"` document API. |
| **Renderer** | The Rust `tiny-skia` + `cosmic-text` implementation behind the adapter. |

## 2. Package and Artifact Layout

### 2.1 Source tree

The plugin lives at `packages/litehtml/`. The checked-in source has this shape:

```text
packages/litehtml/
├── package.json              # runtime-facing package metadata and build scripts
├── index.js                  # public CommonJS API (HTML only)
├── index.d.ts                # public types
├── lib/
│   ├── binding.js            # onde:ffi loader and native symbol declarations
│   └── png.js                # thin bridge to the native Rust PNG encoder
├── native/
│   ├── Cargo.toml
│   ├── Cargo.lock
│   ├── build.rs
│   ├── src/lib.rs            # Rust renderer + exported internal renderer ABI
│   └── csrc/lh_bridge.cpp    # LiteHTML adapter + exported document C ABI
├── scripts/build.sh          # fetch/build LiteHTML, cargo build, copy dylib
├── scripts/pack.sh           # stage and pack the plugin with tuckbox
├── test/                     # native ABI and packaged-plugin tests
└── README.md
```

Generated build output under `.build/`, `native/target/`, and `lib/libonde_litehtml.*` is ignored.
The packed archive is written to `dist/plugins/`, which is already ignored by the repository.

### 2.2 Packed archive

The `onde-plugin/1` archive has `package.json`, `index.js`, `index.d.ts`, `lib/binding.js`, the
target's `lib/libonde_litehtml.dylib`, LICENSE notices, and a generated `onde.plugin.json` (same
staging approach as `@onde/gui-iup`). The runtime never reads source files, Cargo files, tests or
`.build/`. The archive MUST NOT contain application document helpers, themes or a `node_modules`
directory.

The plugin ID is `@onde/litehtml`. It is loaded with
`require("onde:plugin/@onde/litehtml")`, `require("@onde/litehtml")` or the equivalent ESM forms.
It does not modify or extend `@onde/gui-iup`'s module exports.

### 2.3 Dependencies and build inputs

- LiteHTML is fetched at a pinned upstream commit of
  <https://github.com/litehtml/litehtml>. As of this draft the verified upstream commit is
  `48b1d377e66a404323e6ebc258e40473c444c33d`. It is built as a static library with C++17 and
  position-independent code, then linked into the single plugin dylib. It is not a runtime
  dependency and no `litehtml` binary is loaded separately.
- The Rust renderer uses `tiny-skia` for drawing and `cosmic-text` for font discovery, shaping and
  glyph rasterization. Other Rust crates are limited to what those libraries need (for example
  font data and image decoding), pinned by `Cargo.lock`.
- `@onde/litehtml` has no JavaScript runtime dependencies and MUST NOT bundle a document parser.
- `@onde/litehtml` does not require `@onde/gui-iup` in order to load or render. Applications that
  present a frame use the GUI plugin for `gui.surface`/`h.surface`.
- The first validated target is `aarch64-apple-darwin`, matching the current GUI plugin target.
  The adapter uses fixed-width C types and the renderer is portable; additional targets are added
  only when built, packaged and tested.

## 3. HTML Input Boundary

`@onde/litehtml` accepts a UTF-8 HTML string, optionally containing `<style>` and `<body>`, and
returns rendered frames. Callers own document construction, sanitisation and application CSS; the
plugin has no knowledge of how the HTML was produced. It has no theme option and does not inject
application styling.

The plugin MUST treat HTML as inert content: it never executes scripts, invokes application
JavaScript, follows links, or performs network I/O. Sanitisation remains the caller's
responsibility; the native engine only lays out and paints the CSS/HTML subset it supports.

## 4. Public JavaScript API

The package exports the following functions and types (CommonJS primary, with named/default ESM
interop):

```ts
interface DocumentOptions {
    baseUrl?: string;
}

interface RenderOptions {
    width: number;           // logical CSS pixels, > 0
    height: number;          // logical CSS pixels, > 0
    scrollTop?: number;      // default 0, clamped
    scale?: number;          // default 1, > 0 and <= 4
    premultiplied?: boolean; // default false; true skips un-premultiply conversion
}

interface ImageOptions {
    width: number;       // logical CSS pixels, > 0
    height?: number;     // viewport height; omitted means full page
    scrollTop?: number;  // default 0, viewport images only
    scale?: number;      // default 1, > 0 and <= 4
    fullPage?: boolean;  // true => ignore height and render complete content height
    baseUrl?: string;    // one-shot renderToPng only
}

interface Frame {
    width: number;
    height: number;
    pixelWidth: number;
    pixelHeight: number;
    contentWidth: number;
    contentHeight: number;
    scrollTop: number;
    premultiplied: boolean;
    pixels: Uint8Array;
}

interface NativeDocument {
    setHtml(html: string): void;
    render(options: RenderOptions): Frame;
    renderPng(options: ImageOptions): Uint8Array;
    click(x: number, y: number): string | null;
    mouseDown(x: number, y: number, modifiers?: number): boolean;
    mouseUp(x: number, y: number, modifiers?: number): string | null;
    doubleClick(x: number, y: number, modifiers?: number): boolean;
    selectLine(x: number, y: number): boolean;
    selectAll(): boolean;
    clearSelection(): boolean;
    selectionText(): string;
    hover(x: number, y: number): string;
    dispose(): void;
    readonly disposed: boolean;
    [Symbol.dispose](): void;
}

function createDocument(html: string, options?: DocumentOptions): NativeDocument;
function renderToPng(html: string, options: ImageOptions): Uint8Array;
const MouseModifier: { None: 0; Shift: 1; Ctrl: 2 };
```

`createDocument` MUST throw `TypeError` for a non-string `html` and validate the native constructor
result, throwing a descriptive `Error` if the dylib cannot be loaded or the document cannot be
created. `setHtml` MUST throw `TypeError` for a non-string argument. An empty HTML string is allowed
and produces an empty document.

`setHtml` invalidates the previous frame; the logical viewport is unknown until the next `render`.
`render` validates finite positive `width`/`height`, finite `scale` in `(0, 4]`, and a finite
`scrollTop`; omitted `scrollTop` and `scale` default to `0` and `1`. A zero/negative/NaN dimension
MUST throw `RangeError` rather than reaching native code. After a document is disposed, all methods
except reading `disposed` MUST throw an `Error`; `dispose()` is idempotent.

### 4.1 PNG image export

`renderToPng(html, options)` is the one-shot image API: it creates a native document, renders the
requested image, returns PNG bytes, and disposes the document even on failure. It MUST throw
`TypeError` for non-string HTML or a non-object options value. `doc.renderPng(options)` is the same
operation on an existing live document and MUST throw after disposal.

Both APIs return a `Uint8Array` containing a standard PNG: 8-bit RGBA (colour type 6), standard
scanline filtering, zlib-compressed IDAT, valid CRCs, and signature `89 50 4E 47 0D 0A 1A 0A`.
Encoding runs in Rust via the `png` crate against the renderer's straight-alpha RGBA buffer; the
JavaScript bridge only copies the compressed PNG bytes into a JS-owned `Uint8Array` and releases
the native buffer. It adds no npm runtime dependency and no JavaScript-side PNG compression. The
render → encode sequence happens entirely behind one native call; no intermediate RGBA pixel
buffer crosses to JavaScript.

Image dimensions follow the same logical-to-physical rule as frames:

```text
imageWidth  = ceil(width  * scale)
imageHeight = ceil(height * scale)
```

When `height` is provided and `fullPage` is false or absent, `renderPng` emits the viewport image
at `scrollTop`. When `height` is omitted, or `fullPage: true`, it emits the complete document:
measure layout at `width` (using the supplied viewport height if any, otherwise 1), take the
reported `contentHeight`, and rasterize `max(1, ceil(contentHeight))` logical pixels of height at
scroll position 0. The full-page path intentionally produces a taller image for longer documents;
this is the image-export contract, distinct from `render`'s viewport-only allocation.

This is the entire HTML-facing plugin surface. Caller document helpers, theme names and
application styling helpers are not part of it.

## 5. Document Rendering Semantics

### 5.1 Layout and scrolling

Layout is performed at the requested logical viewport width. The full document height is measured
and reported as `contentHeight`. `scrollTop` is clamped to
`max(0, contentHeight - height)`; the clamped value is returned in the frame. `render` MUST paint
only the requested logical viewport (height × width) at that offset, not a full-height image.

`contentWidth` is the document width from LiteHTML. `width` and `height` in a frame are the
requested logical viewport dimensions. Physical dimensions are:

```text
pixelWidth  = ceil(width  * scale)
pixelHeight = ceil(height * scale)
```

Pixel coordinates use `scale` device pixels per logical pixel. Text, boxes, borders, list markers
and clipping MUST respect that scale consistently.

### 5.2 Pixel buffer

`frame.pixels` MUST be a `Uint8Array` of exactly `pixelWidth * pixelHeight * 4` bytes in row-major
order with no padding between rows. Each pixel is 8-bit RGBA: **straight-alpha** by default
(`frame.premultiplied === false`), or **premultiplied-alpha** when `options.premultiplied === true`
(`frame.premu
ltiplied === true`), allowing callers with premultiplied compositors to skip the
per-pixel un-premultiplication pass. The view may borrow native memory, but it MUST remain valid
until the next `render`, `setHtml` or `dispose` call on that document; callers that keep pixels
beyond that must copy them. A frame MUST NOT be shared between documents.

The rasterizer paints into a transparent buffer. A document that needs an opaque paper look
supplies its background via CSS (for example in a `<style>` block provided by the caller or
container); otherwise unpainted pixels remain transparent so the caller can composite over its
surface.

### 5.3 Supported drawing subset

The first implementation MUST render arbitrary HTML/CSS faithfully:

- text runs with correct shaping/line breaking and logical-to-physical scaling; bold and italic
  faces; underline and strikethrough decorations; link colour;
- solid backgrounds including rounded rectangles and inline code backgrounds;
- solid borders, border radii, and block/table layout/clipping;
- list markers (disc, circle, square and ordered markers);
- HTML tables, including column alignment, wrapping cells and cell backgrounds/borders;
- basic linear and radial gradient fills (used only by optional document CSS);
- block/inline layering order emitted by LiteHTML.

The adapter MUST forward LiteHTML's clip regions to the renderer so overflowing content does not
escape its containing box. A draw operation with an empty/zero-area intersection is a no-op.

Remote resource loading is out of scope. The renderer MUST NOT perform network I/O. Inline
`data:` images and local image files are optional for v1; if unsupported, an image MUST NOT crash
layout or prevent surrounding text from rendering. Scripts, forms, animation, web fonts, CSS
transforms/masks/blends and other browser-only features are not required.

The plugin MUST append its own `master.css` to LiteHTML's built-in master stylesheet. That
plugin-owned default CSS supplies interaction cursors for plain HTML documents: text blocks use
`cursor: text` and links use `cursor: pointer`; author CSS can still override them. Pointer
hit-testing exposes the computed CSS cursor through `document.hover(x, y)`; applying that cursor
string to a native surface is the container's responsibility.

### 5.4 Input and links

`document.click(x, y)` takes coordinates in the last rendered viewport (logical pixels, origin at
the surface's top-left, including the last clamped scroll offset). It MUST hit-test against the
last layout and return the anchor URL activated by LiteHTML, or `null` when no link was hit.
The function does not navigate, launch a browser or open an external URL; that policy belongs to
the application. It MUST return a JavaScript string copied from native memory (safe after the
next call) and MUST not crash for out-of-bounds coordinates.

`document.hover(x, y)` updates LiteHTML's hover state for the last layout and returns the reported
CSS cursor string (empty when none). It MAY trigger a repaint by the caller; the returned frame is
not automatically re-rendered.

Text selection follows LiteHTML's word-range model. The pointer gesture API takes the same
viewport-relative logical pixel coordinates and scroll offset as `click`:

- `mouseDown(x, y, modifiers?)` starts a left-button selection gesture. It MUST return `false` for
  out-of-viewport coordinates and `true` when accepted. A plain click clears the previous
  selection and anchors a new selection; holding Shift (modifier bit 0) extends from the existing
  anchor.
- `hover(x, y)` drives the drag endpoint while a gesture is active. The selection range is updated
  from the word under the pointer. The caller repaints after hover calls; the frame is not
  re-rendered automatically.
- `mouseUp(x, y, modifiers?)` finishes the gesture. Coordinates are clamped to the last viewport
  while dragging. It returns the activated anchor URL when the release completes a link click,
  otherwise `null`; an application MUST ignore that URL when the gesture moved beyond its click
  threshold.
- `doubleClick(x, y, modifiers?)` selects the word under the pointer and MUST be called immediately
  after the corresponding `mouseDown` in the same gesture. It returns `true` when a selectable word
  was found.
- `selectLine(x, y)` selects every selectable word on the visual line under the pointer, limited to
  the clicked text block, and MUST be called after the corresponding `mouseDown` in a triple-click
  gesture. It returns `true` when a line was found and completes the selection gesture
  immediately, so later pointer movement does not extend the selection. Wrapped lines select only
  the visual line, not the entire paragraph.
- `selectAll()` selects every selectable word and returns `true` when the selection changed.
  `clearSelection()` clears the range and returns `true` when something was selected.
- `selectionText()` returns the selected UTF-8 text (block boundaries become newlines), or an
  empty string when nothing is selected. Selection is cleared by `setHtml`, `dispose` and a plain
  click outside a word.

The optional `modifiers` argument is an integer mask: bit 0 is Shift and bit 1 is Ctrl. The
exported `MouseModifier` enum supplies the named values. Invalid or non-finite arguments MUST
throw the same kind of TypeError/RangeError as the other pointer methods. The `::selection` CSS
pseudo-element styles selected text and background through LiteHTML's normal drawing callbacks.

`baseUrl` is retained for link normalization and optional future local-resource resolution.
Native layout never invokes the application's JS event loop or callbacks.

### 5.5 GUI presentation contract

`@onde/litehtml` does not add a widget to `@onde/gui-iup`. An application composes an HTML view
with the existing `h.surface`:

```js
h.surface({
    expand: "yes",
    onPaint(g, info) {
        const scale = gui.devicePixelRatio();
        const frame = doc.render({
            width: info.width,
            height: info.height,
            scrollTop,
            scale,
        });
        g.blitRGBA(frame.pixels, 0, 0, info.width, info.height, frame.pixelWidth, frame.pixelHeight);
    },
    onWheel(ev) {
        scrollTop = clampScroll(scrollTop - ev.delta, contentHeight, viewportHeight);
        target.redraw();
    },
    onClick(ev) {
        const url = doc.click(ev.x, ev.y);
        if (url) onLink(url);
    },
})
```

A caller switches documents by passing new HTML to `setHtml` and normally resets `scrollTop` to 0.
A theme change may replace the document's CSS and call `setHtml` again. A dispose/unmount path
releases the native document.

The surface SHOULD be given a stable key, repaint on document/theme/scroll state changes, and
clamp scrolling with the frame's `contentHeight` so wheel input never drives content off-screen.
The frame SHOULD be rendered at `gui.devicePixelRatio()` so a Retina canvas receives a matching
backing-resolution image; rendering at scale 1 makes the canvas upscale and blur the frame.

## 6. Native ABI

### 6.1 ABI rules and ownership

The public native surface is the C ABI exported by `native/csrc/lh_bridge.cpp`. Its functions:

- use only C-compatible fixed-width scalars, `float`, `uint8_t`, `uint32_t`, `size_t`,
  `const char*` and opaque document pointers;
- are `extern "C"` and annotated for default visibility;
- MUST NOT unwind exceptions across the ABI; the adapter catches all C++ exceptions and turns
  them into a failure return plus `onde_lh_error()`;
- are single-thread-affine: a document may only be used from the isolate/thread that created it.

Strings are UTF-8 and NUL-terminated. Returned string pointers are borrowed from the document and
remain valid until the next mutating/query call that replaces that particular string, or until
`onde_lh_destroy`. `onde_lh_error` returns an empty string when there is no error. `NULL` is
allowed only where the contract says so; a null document passed to another function is a no-op
returning failure/NULL.

### 6.2 Document functions

```c
typedef struct onde_lh_document onde_lh_document;

onde_lh_document *onde_lh_create(void);
void              onde_lh_destroy(onde_lh_document *doc);

/* Replace the document source. base_url may be NULL or an empty string. Returns 1 on success. */
int onde_lh_set_html(onde_lh_document *doc, const char *html, const char *base_url);

/* Lay out (if needed) and rasterize the viewport. Returns 1 on success.
   width/height are logical pixels, scale is device pixels per logical pixel.
   `onde_lh_render` produces straight-alpha RGBA; `onde_lh_render_premultiplied`
   leaves pixels in premultiplied RGBA to avoid the un-premultiply pass. */
int onde_lh_render(onde_lh_document *doc, float width, float height,
                   float scroll_top, float scale);
int onde_lh_render_premultiplied(onde_lh_document *doc, float width, float height,
                                 float scroll_top, float scale);

const uint8_t *onde_lh_pixels(const onde_lh_document *doc);
uint32_t       onde_lh_pixel_width(const onde_lh_document *doc);
uint32_t       onde_lh_pixel_height(const onde_lh_document *doc);
float          onde_lh_content_width(const onde_lh_document *doc);
float          onde_lh_content_height(const onde_lh_document *doc);
float          onde_lh_scroll_top(const onde_lh_document *doc);

/* Viewport coordinates using the last render's dimensions and scroll offset. */
const char *onde_lh_click(onde_lh_document *doc, float x, float y);
const char *onde_lh_hover(onde_lh_document *doc, float x, float y);

/* Left-button selection gestures. modifiers: bit 0 Shift, bit 1 Ctrl.
   mouse_down returns 1 when started; mouse_up returns the clicked URL or NULL.
   double_click returns 1 when a word was selected. */
int         onde_lh_mouse_down(onde_lh_document *doc, float x, float y, uint32_t modifiers);
const char *onde_lh_mouse_up(onde_lh_document *doc, float x, float y, uint32_t modifiers);
int         onde_lh_double_click(onde_lh_document *doc, float x, float y, uint32_t modifiers);
int         onde_lh_select_line(onde_lh_document *doc, float x, float y);
int         onde_lh_select_all(onde_lh_document *doc);
int         onde_lh_clear_selection(onde_lh_document *doc);
const char *onde_lh_selection_text(onde_lh_document *doc);

/* Last error, or an empty string. Valid until the next document call. */
const char *onde_lh_error(const onde_lh_document *doc);
```

`onde_lh_set_html` stores the HTML and base URL for the next render; it does not invoke callbacks.
`onde_lh_render` MUST reject non-positive/non-finite width or height and non-finite scale outside
`(0, 4]`; rejected calls leave the prior frame intact and set an error. A successful render sets
the frame's pixel dimensions and content metadata. Calling the getters before a successful render
returns zero/empty values (and `onde_lh_pixels` returns `NULL`).

`onde_lh_click` and `onde_lh_hover` require a successful render. They clamp/ignore out-of-viewport
coordinates without crashing. A click updates LiteHTML's anchor state and returns the URL string
when an anchor was activated, otherwise NULL. It MUST NOT open a URL itself.

The pointer gesture functions also require a successful render and use the last render's scroll
offset. Out-of-viewport `mouse_down`/`double_click` calls return 0; `mouse_up` clamps the endpoint
to the viewport. `onde_lh_select_line` returns 1 when the pointer is on a selectable word and the
visual line range was selected. `onde_lh_select_all` and `onde_lh_clear_selection` return 1 when
the selection changed. `onde_lh_selection_text` returns the current UTF-8 selection (empty string
when none) and its pointer remains valid until the next selection query or document mutation.
`onde_lh_set_html` clears the selection.

```c
/* Render and encode PNG in native memory. full_page != 0 first measures at the
   supplied viewport height, then renders the full content height. Returns an
   allocated PNG buffer and its length; release it with the paired free call. */
uint8_t *onde_lh_render_png(onde_lh_document *doc, float width, float height,
                            float scroll_top, float scale, int32_t full_page,
                            size_t *out_len);
void     onde_lh_free_png_buffer(uint8_t *ptr, size_t len);
```

`onde_lh_render_png` updates the document's current rendered frame like `onde_lh_render` and
performs the PNG compression in Rust. A null return means rendering or encoding failed; the
JavaScript layer raises an error. `onde_lh_free_png_buffer` MUST receive exactly the pointer and
length returned by the encoder.

### 6.3 Internal adapter contract

The C++ adapter implements every pure virtual of the pinned LiteHTML
`litehtml::document_container` and applies these rules:

- **Text:** `create_font` forwards the family, pixel size, weight, italic and decoration fields to
  the renderer; font metrics come back from cosmic-text. `text_width` and `draw_text` forward to
  the renderer with the same font handle, colour, logical position and clip rectangle.
- **Boxes:** solid fills pass the border box, corner radii and clip; borders pass all four widths,
  colours, styles and radii. Clip chains from LiteHTML are intersected to a single logical clip
  rectangle before crossing the internal ABI.
- **Markers:** disc/circle/square list markers are drawn directly; ordered markers are drawn via
  the same text path with the marker font.
- **Viewport:** `get_viewport` and `get_media_features` report the last requested logical viewport;
  rendering uses LiteHTML's render/draw coordinates without extra scaling.
- **Navigation:** `on_anchor_click` stores the last activated URL; `set_cursor` stores the last CSS
  cursor; no callback re-enters JavaScript.
- **Clipping:** drawing is clipped to both LiteHTML's `clipping*` chain and any layer clip box.
  Content outside the viewport is not drawn.
- **Unsupported calls:** opacity layers, box shadows, masks, blends, transforms, form controls and
  remote images MAY be ignored or reduced to a solid fallback; they MUST NOT crash or abort a
  layout.

The native renderer's font and hidden handle types use `uintptr_t`/`uint64_t` internal identifiers
only; they are not exposed to applications.

## 7. Security, Performance and Lifecycle

- The plugin performs HTML layout and rasterization only. It adds no document-source dependency,
  performs no network requests, executes no scripts and invokes no JavaScript callbacks.
- Loading the dylib uses `onde:ffi.dlopen`, so `ffi.load` is required under `--permission` (as for
  every native plugin). The plugin does not add a core capability or bypass permissions.
- Callers should sanitize HTML before passing it in and treat returned link URLs cautiously before
  opening them externally. The inert native engine is not a general-purpose browser sandbox.
- The renderer allocates only the current viewport image, not the full document height, and reuses
  that framebuffer when `(pixelWidth, pixelHeight)` are unchanged. It MUST remain responsive for a
  300–500 px reading-column width and representative long-form HTML documents. This ADR does not
  promise browser-grade CSS completeness or animation performance.
- During pure vertical scrolling (unchanged document/layout/width/height/scale, no selection or
  hover mutation, no fixed-position boxes, and a whole-logical-pixel / integer-physical-pixel
  vertical delta smaller than the viewport height), the renderer MAY shift surviving rows inside the
  existing framebuffer and rasterize only the newly exposed strip. Layout MUST be skipped via
  `render_if_needed` when layout inputs are unchanged. (LiteHTML calls `position::round()` on text
  positions during draw, so fractional logical scroll offsets fall back to a full viewport draw.)
- Text shaping and glyph rasterization caches are bounded LRU caches so memory stays flat on long
  documents; the `cosmic-text` `FontSystem` is shared per isolate thread across live documents.
  The adapter releases its copy of the raw HTML string once LiteHTML has parsed the document.
  Text clipping uses integer bounds rather than allocating full-viewport alpha masks; shape/gradient
  clip masks are sized to the clip region or reused.
- Native documents are not freed by garbage collection. Applications MUST call `dispose()` or use
  `using`/`Symbol.dispose`. Calls after disposal throw; double dispose is a no-op.

## 8. Verification and Acceptance

The implementation is acceptable when all of the following exist and pass:

1. **HTML/native API tests** (`packages/litehtml/test/native.test.js` under `onde`):
   create/render/dispose, frame byte length and RGBA shape, width/height/scale, scroll clamping and
   changed pixels after scrolling, headings/tables/borders/inline CSS text rendered into non-empty
   pixels, click returns the expected link URL, hover returns a cursor string, validation of bad
   options and post-dispose errors. PNG tests validate the signature, IHDR dimensions/colour type,
   chunk CRCs, scanline pixels, full-page height, HiDPI dimensions and one-shot `renderToPng`.
   These tests use HTML only.
2. **Boundary test**: `@onde/litehtml`'s package, archive and loaded module surface contain no
   document-source helper, theme option or external parser dependency.
3. **GUI integration test**: an HTML view built on the plugin renders a representative long-form
   document with a wide table, code blocks and inline `<br>`; scrolling and link hit-testing work;
   switching documents and themes repaints; closing the view disposes the document.
4. **Packaging test**: `scripts/build.sh`, `tuckbox plugin pack`, `tuckbox plugin add`,
   `tuckbox plugin verify` and loading through `require("onde:plugin/@onde/litehtml")` under
   `onde`; the archive contains no application document code and no `node_modules`.
5. **Visual check**: light and dark HTML view screenshots (retina-capable) confirm readable contrast,
   wrapped table cells, no clipped text, and scroll behaviour within the native window.

The existing runtime conformance, plugin and GUI plugin suites MUST remain green; this feature
does not change their contracts.
