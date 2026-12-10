# gui-gallery

Interactive **Widget Gallery** showcasing all 50 native widgets in **`@onde/gui-iup`** (48 standard IUP widgets + `canvas` & CSS-styled `surface`), organized by category inside `h.tabs`:

1. **Basics & Inputs** ([tabs/basics.js](./tabs/basics.js)) — `label`, `button`, `text` (single, password, readonly, multiline), `toggle`, `radio`, `link`, `separator`
2. **Lists & Ranges** ([tabs/lists.js](./tabs/lists.js)) — `list` (dropdown & listbox), `progress` (determinate & marquee), `slider`, `dial`, `datePick`, `calendar`
3. **Table & Tree** ([tabs/data.js](./tabs/data.js)) — `table` (sortable, alternating rows, live row append) and `tree` (branches, leaves, selection & execute events)
4. **Colors** ([tabs/colors.js](./tabs/colors.js)) — `colorBar`, `colorBrowser`, and live `backgroundBox` color swatch
5. **Layouts** ([tabs/layouts.js](./tabs/layouts.js)) — `grid`, `zbox` (card deck), `expander`, `multiBox`, `split`, `frame`, `scroll`, `sbox`, `cbox`, `detachBox`, `fill`, `space`
6. **Dialogs & System** ([tabs/system.js](./tabs/system.js)) — `fileDialog`, `messageDialog`, `colorDialog`, `fontDialog`, `progressDialog`, `popover`, `clipboard`, `notify`, `timer`, plus a top-level `menu` / `submenu` / `item` / `menuSeparator` bar in [app.js](./app.js)
7. **Canvas & Surface** ([tabs/surface.js](./tabs/surface.js)) — `canvas`, `surface`, GTK-style `#name`/`.class` CSS via `gui.theme.addCss`, live `--sys-*` Light/Dark theme switching, `gui.reactiveStyle` Proxy, SVG icons, and custom `onPaint` controls (switch & sparkline)

## Setup & Run (macOS)

From the repository root:

```sh
# 1. Build & pack @onde/gui-iup
./packages/gui-iup/scripts/pack.sh --build

# 2. Install @onde/gui-iup into examples/gui-gallery/plugins/
(
  cd examples/gui-gallery
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-*.tar.zst
)

# 3. Launch the Widget Gallery
./target/release/onde examples/gui-gallery/app.js
```

## Reference

- [docs/reference/gui/README.md](../../docs/reference/gui/README.md) — per-category reference for all 50 widgets shown here
- [docs/guides/gui.md](../../docs/guides/gui.md) — beginner GUI & MVU tutorial
