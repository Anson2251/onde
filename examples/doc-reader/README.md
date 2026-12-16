# Doc Reader

A native desktop Markdown documentation browser. It uses the standard remark package family to
turn Markdown into sanitized HTML, the `@onde/litehtml` plugin to lay out and rasterize that HTML,
and the `h.htmlview` widget from `@onde/gui-iup` to display it.

The example is split into a **tree** of Markdown documents and a **reading surface**:

```text
┌──────────────────────┬──────────────────────────────────────────┐
│ Documents            │ Title             guides/gui.md · 42 lines│
│ ▼ docs               │                                          │
│   ▼ guides           │  rendered Markdown / HTML / CSS          │
│     GUI guide        │  headings · tables · links · code        │
│   ▼ spec             │                                          │
│     Specifications   │  scroll with wheel / arrows / page keys  │
│   ▼ reference        │                                          │
│     GUI reference    │                                          │
└──────────────────────┴──────────────────────────────────────────┘
```

## Features

- Tree of `.md` / `.markdown` files under the open folder, sorted by directories then files and
  labelled from each document's first level-one heading.
- Native `h.htmlview` reader painted from LiteHTML RGBA frames at the display's backing scale;
  it owns theme CSS, scrolling, selection, cursor changes and the context menu.
- GFM tables with alignment and wrapping cells, fenced code, block quotes, lists, inline HTML and
  links; `htmlview` supplies generic HTML styles and theme variables, while Markdown adds only its
  custom `datatype` styling.
- Scroll with the mouse wheel, arrow keys, Page Up/Down, or Home/End.
- Click internal `app://doc/...` or relative Markdown links to navigate; the current path and its
  line count sit above the reading surface. Links outside the documentation folder open in the
  system browser (`open`, `start`, or `xdg-open` depending on the platform).
- Drag over words to select text, Shift-click to extend, double-click a word, or triple-click a
  visual line. Right-click for **Copy** and **Select All**, or use the **Edit** menu (`Ctrl+C` /
  `Ctrl+A` on macOS use the Command key). Selection text is written to the native clipboard.
- **Open Folder…** browses another Markdown directory, **Reload** rescans and rereads, and
  **Light** / **Dark** switch the native appearance; the `htmlview` widget automatically refreshes
  its theme CSS.

## Run

From the repository root, build the two native plugin archives and install this example's
dependencies:

```sh
./packages/gui-iup/scripts/pack.sh --build
./packages/litehtml/scripts/pack.sh --build

(cd examples/doc-reader && pnpm install --frozen-lockfile)
```

Install both plugins into `examples/doc-reader/plugins/` with tuckbox:

```sh
(cd examples/doc-reader && \
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst \
    ../../dist/plugins/onde-litehtml-0.1.0-aarch64-apple-darwin.tar.zst)
```

Then start the reader:

```sh
./target/release/onde examples/doc-reader/app.js
```

Pass a different documentation folder as the first argument, or set `DOC_READER_ROOT`:

```sh
./target/release/onde examples/doc-reader/app.js ./docs
DOC_READER_ROOT=./docs ./target/release/onde examples/doc-reader/app.js
```

## Walkthrough

1. The default folder is the project's [docs/](../../docs/README.md) tree, and it opens the
   documentation index there.
2. Select a leaf in the left tree. The right pane renders it immediately.
3. Scroll the reading pane. The tree and toolbar stay fixed while the document scrolls.
4. Follow links between pages in the documentation.
5. Edit any Markdown file in your editor, then press **Reload** in Doc Reader.
6. Use **Open Folder…** to load another directory of Markdown files.

## Architecture

| File | Responsibility |
| --- | --- |
| `app.js` | MVU model, tree selection, folder dialogs, toolbar and `h.htmlview` |
| `lib/markdown.js` | standard remark/rehype pipeline and Doc Reader-specific `datatype` CSS |
| `lib/docs.js` | recursive Markdown discovery, titles and file reading |
| `lib/tree.js` | deterministic IUP tree population and node-id map |

The Markdown pipeline uses `unified`, `remark-parse`, `remark-gfm`, `remark-rehype`, `rehype-raw`,
`rehype-sanitize`, and `rehype-stringify` directly from `package.json`; it is not bundled into the
LiteHTML plugin. `h.htmlview` renders at the display's backing scale and blits into its surface
so Retina text stays sharp. The default document text is sans-serif, with monospace limited to
inline code and code blocks. Document colors, type size, and corner radius come
from `gui.theme.getVar(...)` (`--sys-surface`, `--sys-surface-fg`, `--sys-link`, `--sys-border`,
`--sys-hover-bg`, `--sys-muted-fg`, `--sys-font-size`, `--sys-radius`) rather than fixed palettes.
`h.htmlview` generates the generic HTML and theme CSS itself and refreshes it on system or app
appearance changes, preserving the reading position. [markdown.js](lib/markdown.js) only emits the
Doc Reader-specific `datatype` rule and references the theme variable for its accent color.

## Notes

- The reader is currently validated for macOS / Cocoa with an arm64 build of the GUI plugin.
- External links are launched with `open` (macOS), `cmd.exe /c start` (Windows), or `xdg-open`
  (Linux). Under an enforced permission policy, grant `child.spawn` for that launcher.
- LiteHTML is a deliberately limited HTML/CSS engine: scripts, forms, remote images and web fonts
  are not part of the document subset. Markdown images are not fetched.
- Internal links may use `app://doc/<relative-path>` or ordinary relative Markdown paths.
- Text selection follows LiteHTML's word-range selection model: dragging or Shift-clicking selects
  whole words, double-clicking selects one word, and triple-clicking selects the visual line within
  its text block. Selection is cleared by a plain click or a document/theme change. IUP's
  `BUTTON_CB` only exposes an `iup_isdouble` flag (no triple-click flag), so the reader tracks
  consecutive clicks in JavaScript before calling `doc.selectLine()`.
