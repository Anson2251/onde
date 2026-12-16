# Specifications (`onde` 1.0)

Normative technical specifications for **`onde`**'s runtime contracts, binary formats, CLI
interfaces, security boundaries, and first-party plugin ABIs. Each specification reflects the
current implementation using RFC-2119 terminology (**MUST**, **MUST NOT**, **SHOULD**, **MAY**).

> [← Docs Home](../README.md) · [Guides](../guides/README.md) · [API Reference](../reference/README.md) · [ADRs](../adr/README.md) · [Plans](../plans/README.md)

## Implemented 1.0 Specifications

| Specification | Scope | Related ADR / Plan |
| --- | --- | --- |
| [runtime-core.md](runtime-core.md) | Isolate boot, microtask scheduler, event loop & `onde:loop` sources, ops/handles/HTTP, module resolver, `AsyncContext`, workers/signals, LZ4 stdlib bytecode, `onde` CLI | [ADR-0001..0009](../adr/README.md), [ADR-0014](../adr/0014-loop-sources.md), [ADR-0015](../adr/0015-lz4-stdlib-bytecode.md) |
| [standalone-build.md](standalone-build.md) | `ondec build` / `bundle` / `sdk`, `ONDEPAY` & `ONDESNAP` binary formats, `ln-abi` stamps, SDK matrix, signing, `libonde` C ABI, plugin staging & `.app` bundles | [ADR-0012](../adr/0012-plugins.md), [guide](../guides/standalone-build.md), [plan](../plans/standalone-build-plan.md) |
| [permissions.md](permissions.md) | `--permission` default-deny model, CLI flags, JSONC policy schema & file checks, all 9 capabilities, `ERR_ACCESS_DENIED`, `process.permission.has()`, worker inheritance | [ADR-0011](../adr/0011-permissions.md), [permissions-plan.md](../plans/permissions-plan.md) |
| [ffi.md](ffi.md) | `onde:ffi` `dlopen`, ABI type system, inference & varargs limits, `Struct`/`CArray`/`Ptr`/`ref`/`read`, `Callback` trampolines & re-entrancy guards, `Symbol.dispose`, `--trace-ffi` | [ADR-0010](../adr/0010-ffi-dlopen.md), [ffi-plan.md](../plans/ffi-plan.md) |
| [plugins.md](plugins.md) | `onde-plugin/1` `.tar.zst` archive format, manifests & lockfiles, `tuckbox plugin` CLI, runtime plugin roots & specifier resolution (`ERR_AMBIGUOUS_PLUGIN`), `onde:plugin` API | [ADR-0012](../adr/0012-plugins.md), [plugins-plan.md](../plans/plugins-plan.md) |
| [sqlite.md](sqlite.md) | `node:sqlite` (`Database`, `DatabaseSync`, `Statement`, `StatementSync`, `Session`, `backup`, `constants`), type conversions, callbacks/vtabs, permissions, Node divergences | [sqlite-plan.md](../plans/sqlite-plan.md) |
| [repl.md](repl.md) | Interactive REPL (`ln-repl`), `repl` feature flag, TTY raw mode & piped mode, keybindings, multiline continuation, dot commands, top-level `await`, `_`/`_error` | [ADR-0016](../adr/0016-repl.md), [repl-plan.md](../plans/repl-plan.md) |
| [gui-plugin.md](gui-plugin.md) | `@onde/gui-iup` single-cdylib packaging, `gui_shim.h` C ABI, `onde:loop` wait/drain, FFI safety invariants, event dispatcher, `Element` proxy, MVU & `gui.factory` | [ADR-0017](../adr/0017-gui-plugin.md), [gui-plugin-plan.md](../plans/gui-plugin-plan.md) |
| [gui-surface.md](gui-surface.md) | 2D `canvas` & `DrawContext`, `Onde-CSS-1` CSS subset, live `--sys-*` `gui.theme`, reactive CSS-in-JS `Proxy`, transparent `_ONDE_TRANSPARENT` compositing, `surface` widget | [ADR-0018](../adr/0018-gui-canvas-and-surface.md), [gui-surface-plan.md](../plans/gui-surface-plan.md) |
| [litehtml.md](litehtml.md) | HTML-only `@onde/litehtml` plugin: pinned LiteHTML layout, Rust tiny-skia/cosmic-text rasterization, straight-alpha RGBA frames, scroll/click API, HiDPI presentation via `gui.surface` | [ADR-0019](../adr/0019-litehtml-markdown-view.md) |

## Upcoming (Not Yet Specified for 1.0)

- **Web Platform (M11, target 1.1):** Currently tracked in [ADR-0013](../adr/0013-web-platform.md) and [docs/plans/m11-plan.md](../plans/m11-plan.md).
- **WebAssembly (`onde:wasm`):** Draft design in [docs/plans/wasm-plan.md](../plans/wasm-plan.md).
