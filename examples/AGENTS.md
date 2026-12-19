# `examples/` — Example Apps Guide

Runnable example apps demonstrating `onde` plugins and native desktop workflows.

## Tracked Examples

| Example | What It Shows |
| --- | --- |
| `doc-reader/` | Markdown documentation browser using remark → sanitized HTML → `@onde/litehtml` → `h.htmlview` |
| `gui-counter/` | Imperative counter, tier-1 controls (`controls.js`), and idle/timer wakeup benchmark (`bench/`) |
| `gui-gallery/` | Tabbed widget gallery covering `@onde/gui-iup` widgets (`tabs/*.js`) |
| `gui-todo/` | MVU Todo app (`gui.app` + `h`), `gui.factory`, and async `fs.promises` persistence (`todos.json`) |

## Rules

- `plugins/@onde/` and `.tuckbox/` inside example directories are installed plugin artifacts;
  manage them via `tuckbox plugin` rather than hand-editing unpacked plugin files.
- Keep example code aligned with the current `@onde/gui-iup` and `@onde/litehtml` APIs and
  `index.d.ts` definitions. Update example READMEs when behavior or widget counts change.
- Ignore and do not modify untracked local experiment folders under `examples/` unless explicitly
  asked.
