# `vendor/` — Vendored Engine Guide

`vendor/` contains `rquickjs-sys 0.14.0` with its bundled **quickjs-ng 0.17.0** sources patched
for `onde`'s host-owned job queue and async context (ADR-0009). Root `Cargo.toml` wires it in via
`[patch.crates-io]`.

See [vendor/README.md](README.md) and [docs/internals/engine-patch.md](../docs/internals/engine-patch.md)
for full details.

## What Is Modified

Everything in `vendor/rquickjs-sys` matches published `rquickjs-sys 0.14.0` except:

1. `build.rs` adds `cargo:rerun-if-changed=quickjs` so edits to `quickjs/*.c` trigger rebuilds.
2. `job-queue-hook.patch` is applied to `quickjs/` (adds `JS_SetJobQueueHook`, opaque `JSJob` with
   `int64_t tag`, `JS_JobContext`/`JS_JobTag`/`JS_JobSetTag`/`JS_JobRun`/`JS_JobFree`, promise tags,
   `JS_SetAsyncFunctionHook`, `JS_SetAsyncStackHook`, `JS_DescribeStackFrame`/`JS_FreeStackFrameDesc`,
   and `JS_Malloc`/`JS_Free`).

Note: A stale comment in root `Cargo.toml` mentions `0.16.2`, but `vendor/rquickjs-sys/quickjs/quickjs.h`
is **0.17.0** (`QJS_VERSION_MAJOR=0`, `MINOR=17`, `PATCH=0`).

## Rules

- **Do not edit committed bindgen output (`src/`), `quickjs.bind.h`, or `wasm-shim/`.** New C entry
  points are declared by hand in `crates/ln-engine/src/ffi.rs`.
- **Keep the patch inert when no hook is installed** so upstream quickjs-ng behavior stays intact.
- **Excluded from root format/lint:** `oxfmt` ignores `vendor/`.
- **Do not casually bump to quickjs-ng 0.18.x:** 0.18 changes `JS_SetModuleLoaderFunc2`,
  `JS_FinishDynamicImport`, and `JSInterruptHandler` signatures, which conflict with `rquickjs 0.14.0`
  bindings. Upgrading requires upgrading `rquickjs` together.
- **Allocator invariant:** Buffers freed by QuickJS must be allocated via `JS_Malloc` / freed via
  `JS_Free`, not libc `malloc`.

## Patch Check & Rebase Workflow

```sh
cd vendor/rquickjs-sys
patch -p1 --dry-run < ../job-queue-hook.patch
```

After any engine rebase or patch change, regenerate `vendor/job-queue-hook.patch` from the pristine
upstream tree and verify:

```sh
cargo test --all && ./test/conformance/run.sh && ./test/differential.sh
```

Update [vendor/README.md](README.md) and [docs/internals/engine-patch.md](../docs/internals/engine-patch.md)
whenever the pin or patch changes (see [docs/AGENTS.md](../docs/AGENTS.md)).
