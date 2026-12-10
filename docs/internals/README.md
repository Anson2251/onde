# Runtime Internals

Contributor architecture notes, boot sequence, test harnesses, and QuickJS engine integration details.

> [← Docs Home](../README.md) · [ADRs](../adr/README.md) · [Plans](../plans/README.md)

| Document | Contents |
| --- | --- |
| [Architecture](architecture.md) | Component map, crate boundaries, boot sequence, and runtime data flow. |
| [Internals & Harnesses](internals.md) | Repository layout, current runtime inventory, test harnesses, and ADR reading order. |
| [QuickJS Engine Patch](engine-patch.md) | Host-owned job queue and async context patch applied to `quickjs-ng` in `vendor/rquickjs-sys`. |
| [Native Candidates in `js/lib`](native-candidates.md) | Analysis of JS stdlib hot paths considered for native Rust acceleration. |
