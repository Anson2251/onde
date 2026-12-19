# `packages/` — First-Party Native Plugins Guide

First-party plugins packaged as `onde-plugin/1` `.tar.zst` archives (ADR-0012) and loaded via
`onde:plugin/@onde/<name>`. Under `--permission`, loading their native shared libraries requires
`ffi.load`.

## Packages

### `@onde/gui-iup` (`packages/gui-iup/`)

Native desktop GUI plugin backed by **IUP 4.1.0** (pinned `gen2brain/iup-go`) and `onde:loop`
(ADR-0017, ADR-0018). Current target: **macOS (Cocoa)** Phase 1; Linux GTK and Windows Win32 are
deferred.

- `index.js`, `index.d.ts` — public API and TypeScript types (`h.*`, MVU `gui.app`, `gui.factory`,
  `gui.theme`, `gui.styleSheet`, `gui.reactiveStyle`, 51 widgets including `canvas`, `surface`,
  and optional `htmlview`).
- `lib/` — JS binding, widgets, enums, events, declarative MVU, factory, canvas, CSS, surface, theme,
  htmlview.
- `shim/` — C ABI bridge (`gui_shim.c`, `gui_shim.h`, `gui_wait_cocoa.m`).
- `patches/` — idempotent Cocoa patches applied to pinned `iup-go` during build (`patches/README.md`).
- `scripts/build.sh` — fetches `iup-go`, applies patches, builds single `lib/libonde_gui.dylib`.
- `scripts/pack.sh` — packs `.tar.zst` plugin archive via `tuckbox plugin pack`.
- `test/run.sh` — unit, CSS, declarative, detach, loop, surface, and tuckbox e2e tests.

### `@onde/litehtml` (`packages/litehtml/`)

HTML-only native renderer (ADR-0019): pinned **LiteHTML** C++17 layout + Rust `tiny-skia` /
`cosmic-text` rasterization producing straight-alpha RGBA frames or encoded PNG bytes. Markdown
parsing and sanitization belong to the caller, not this plugin.

- `index.js`, `index.d.ts`, `master.css` — public API (`createDocument`, `renderToPng`, selection
  and pointer gesture APIs), TypeScript types, and default cursor stylesheet.
- `lib/` — `binding.js`, `png.js`, and built `libonde_litehtml.dylib`.
- `native/` — Rust crate + C++ adapter (`Cargo.toml`, `build.rs`, `csrc/`, `src/`).
- `scripts/build.sh`, `scripts/pack.sh` — builds LiteHTML + Rust cdylib and packs `.tar.zst`.
- `test/native.test.js` — native renderer tests.

## Rules & Doc Sync

- Do not edit or commit build outputs under `.build/`, `native/target/`, or `dist/plugins/`.
- Keep `index.d.ts` aligned with JS exports.
- Documents are single-thread-affine and explicitly disposed (`dispose()` / `Symbol.dispose`).
- When changing widget signatures, C shims, CSS support, or LiteHTML APIs, update the matching
  specs/references in `docs/spec/` (`gui-plugin.md`, `gui-surface.md`, `litehtml.md`),
  `docs/reference/gui/`, and `docs/guides/gui.md` (see [docs/AGENTS.md](../docs/AGENTS.md)).
