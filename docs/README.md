# `onde` Documentation

Welcome to the **`onde`** documentation. Docs are organized by audience: user guides and API
references come first, followed by runtime internals, architecture decision records (ADRs),
implementation plans, and research notes.

---

## [Guides](guides/README.md) (Getting Started & Workflows)

- [Getting Started with Native GUIs (`@onde/gui-iup`)](guides/gui.md) — Step-by-step tutorial covering your first window, `h.*` signatures, MVU, `ref`, `gui.factory`, `surface`, and permissions.
- [FFI Guide (`onde:ffi`)](guides/ffi.md) — Calling C libraries via `dlopen`, typed boxers, structs, `Callback`, and `using` / `Symbol.dispose`.
- [Permissions Guide (`--permission`)](guides/permissions.md) — Capability flags, JSONC policy files, and security boundaries.
- [Standalone Builds & App Bundles (`ondec`)](guides/standalone-build.md) — Build a single executable, a portable bundle, or a macOS `.app` from a JS/TS app.
- [Tuckbox Package & Plugin Manager](guides/tuckbox.md) — Installing npm packages, replaying lockfiles, and managing local `.tar.zst` plugins.

---

## [API Reference](reference/README.md)

- [Node.js Compatibility Matrix](reference/compat.md) — Supported `node:*` modules, globals, and deliberate divergences.
- [`onde:` Extension Modules](reference/onde/README.md) — Reference for [`onde:ffi`](reference/onde/ffi.md), [`onde:loop`](reference/onde/loop.md), [`onde:lz4`](reference/onde/lz4.md), [`onde:plugin`](reference/onde/plugin.md), and [`onde:zstd`](reference/onde/zstd.md).
- [`@onde/gui-iup` Widget & Theme Reference](reference/gui/README.md) — Organized by category:
  - [Basics & Inputs](reference/gui/basics.md) · [Lists, Ranges & Dates](reference/gui/lists.md) · [Table & Tree](reference/gui/data.md) · [Colors](reference/gui/colors.md) · [Layouts & Containers](reference/gui/layouts.md) · [Menus, Dialogs & System](reference/gui/system.md) · [Canvas, Surface & CSS](reference/gui/surface.md)
  - [Plugin Architecture & Lifecycle](reference/gui/plugin.md) · [Canvas & `Onde-CSS-1` Normative Spec](spec/gui-surface.md)

---

## [Specifications](spec/README.md)

Normative RFC-2119 contracts reflecting the current 1.0 implementation:

- [Runtime Core](spec/runtime-core.md) · [Standalone Build (`ondec`)](spec/standalone-build.md) · [Permissions (`--permission`)](spec/permissions.md) · [FFI (`onde:ffi`)](spec/ffi.md) · [Plugins (`onde-plugin/1`)](spec/plugins.md) · [SQLite (`node:sqlite`)](spec/sqlite.md) · [REPL (`ln-repl`)](spec/repl.md) · [GUI Plugin (`@onde/gui-iup`)](spec/gui-plugin.md) · [Canvas & `surface`](spec/gui-surface.md) · [LiteHTML HTML renderer (draft)](spec/litehtml.md)

---

## Contributor & Design Docs

- **Internals ([docs/internals/](internals/README.md)):** [Architecture](internals/architecture.md) · [Internals & Harnesses](internals/internals.md) · [QuickJS Engine Patch](internals/engine-patch.md) · [Native Module Candidates](internals/native-candidates.md)
- **Decisions ([docs/adr/](adr/README.md)):** `0001`–`0019`, including [ADR-0010 FFI](adr/0010-ffi-dlopen.md), [ADR-0011 Permissions](adr/0011-permissions.md), [ADR-0012 Plugins](adr/0012-plugins.md), [ADR-0014 Loop Sources](adr/0014-loop-sources.md), [ADR-0016 REPL](adr/0016-repl.md), [ADR-0017 GUI Plugin](adr/0017-gui-plugin.md), [ADR-0018 Canvas & Surface](adr/0018-gui-canvas-and-surface.md), [ADR-0019 LiteHTML View](adr/0019-litehtml-markdown-view.md)
- **Roadmap & Plans:** [Roadmap](roadmap.md) · [Implementation Plans](plans/README.md)
- **Research Notes:** [docs/research/](research/README.md)
