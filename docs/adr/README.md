# Architecture Decision Records (ADRs)

Design decisions shaping `onde`'s engine, scheduler, module system, FFI, permissions, plugins, REPL,
and native GUI stack. See [internals.md](../internals/internals.md) §5 for a suggested reading order.

> [← Docs Home](../README.md) · [Internals](../internals/README.md) · [Plans](../plans/README.md)

| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-engine-baseline.md) | Engine baseline and binding strategy | accepted |
| [0002](0002-microtask-scheduler.md) | Microtask execution model | accepted |
| [0003](0003-event-loop.md) | Event loop and I/O offload | accepted |
| [0004](0004-module-system.md) | Module system: native ESM, JS CJS loader, one resolver | accepted |
| [0005](0005-ops-protocol.md) | Ops protocol | accepted |
| [0006](0006-handles-and-events.md) | Handles and events — the streaming half of the I/O protocol | accepted |
| [0007](0007-http-codec.md) | The HTTP/1.1 codec is a sans-io state machine | accepted |
| [0008](0008-processes-and-threads.md) | Threads, workers and child processes | accepted |
| [0009](0009-async-context.md) | Async context — host-owned jobs, engine-side tags | accepted |
| [0010](0010-ffi-dlopen.md) | `dlopen` FFI — libffi, optional declarations, decoded structs | accepted |
| [0011](0011-permissions.md) | Permissions — opt-in allow-list policy enforced below JS stdlib | accepted |
| [0012](0012-plugins.md) | Plugin packages — `.tar.zst` format, `tuckbox plugin` installer | accepted |
| [0013](0013-web-platform.md) | Web platform in JavaScript over existing transport | proposed / in progress |
| [0014](0014-loop-sources.md) | Loop sources — reusable wait hook for native event loops | proposed / implemented |
| [0015](0015-lz4-stdlib-bytecode.md) | LZ4-compressed bytecode for the embedded stdlib | accepted |
| [0016](0016-repl.md) | Interactive REPL (`ln-repl`) linked into `ln-cli` | accepted |
| [0017](0017-gui-plugin.md) | Native GUI Plugin (`@onde/gui-iup`) | accepted |
| [0018](0018-gui-canvas-and-surface.md) | 2D Canvas, CSS-Subset Styling & Reactive `surface` Widget | implemented |
| [0019](0019-litehtml-markdown-view.md) | Native HTML View with LiteHTML and a remark Markdown Layer | accepted |
