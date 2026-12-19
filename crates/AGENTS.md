# `crates/` — Rust Workspace Guide

All 18 workspace crates live here (`Cargo.toml`, edition 2021, MSRV `1.89`). Read
[docs/internals/architecture.md](../docs/internals/architecture.md) before changing crate boundaries.

## Isolate & Dependency Model

One isolate = one OS thread = one `JSRuntime` + one scheduler (`ln-sched`). Blocking/async I/O is
offloaded to `ln-io`'s tokio pool; only owned Rust values and payload-free `Completion(u64)` ids
cross back to the isolate thread.

`ln-cli` → `ln-runtime` → `{ln-sched, ln-engine, ln-modules, ln-io, ln-http, ln-crypto, ln-zlib, ln-sqlite, ln-ffi, ln-perm, ln-repl, ln-error}`

## Crate Ownership & Boundaries

| Crate | Owns | Must NOT |
| --- | --- | --- |
| `ln-abi` | Shared engine ABI identity stamp (`libonde`, `ondec`, runtime) | Pull engine or I/O deps |
| `ln-error` | `NodeError`, errno→code and message tables | Know QuickJS or runtime policy |
| `ln-sched` | Tick/microtask queues, checkpoint, timers, loop driver | Know QuickJS; carry `OpDone` payloads |
| `ln-modules` | CJS/ESM resolution, `package.json` maps, file URLs, CJS export scan | Know QuickJS or decide runtime policy |
| `ln-perm` | `--permission` capabilities, JSONC policy parser, rule matcher | Depend on QuickJS or bypass checks |
| `ln-http` | Sans-I/O HTTP/1.1 codec (framing, chunking, limits) | Own sockets, depend on tokio |
| `ln-crypto` | Hash, HMAC, HKDF, random generation | Do I/O, depend on tokio, hold `JSValue` |
| `ln-zlib` | gzip/zlib/raw-deflate and crc32 | Know QuickJS or tokio |
| `ln-sqlite` | SQLite connections, statements, sessions, vtabs, backup | Know QuickJS or tokio |
| `ln-ffi` | `dlopen` handles, `ffi_type` trees, structs, closures, errno | Know QuickJS or decide Node/JSON policy |
| `ln-engine` | `JSRuntime`/`JSContext`, host-owned job queue, patched FFI, SAB allocator | Contain Node semantics |
| `ln-io` | fs ops, tokio offload pool, TCP/Unix/TLS transports, proc, signals | Hold `JSValue` or call into JS |
| `ln-payload` | `ONDEPAY` / `ONDESNAP` payload format for standalone apps | Depend on CLI logic |
| `ln-runtime` | Bootstrap, host globals (`src/host/`), module loader (`src/modules.rs`), ops/handles/workers, errors, trace | Touch raw `JSJob` or run engine jobs directly |
| `ln-repl` | Interactive REPL (`termios` raw mode, line editing, dot commands) | Own runtime semantics |
| `ln-cli` | Thin `onde` binary (`clap` args, budget flags, entry dispatch) | Hold runtime semantics |
| `ln-embed` | C ABI (`include/onde.h`) and static `libonde-<tuple>.a` | Assume `ln-cli`'s default features |
| `ondec` | Standalone build/bundle/SDK tool (`build`, `bundle`, `sdk`) | Hardcode ABI or duplicate runtime logic |

## Important Conventions

- **`ln-engine` boundary:** Only `crates/ln-engine/src/ffi.rs` declares the patched `quickjs-ng`
  `extern "C"` functions. Only `ln-engine` touches raw `JSJob`. Exceptions become `CaughtError` at
  the boundary — never leave a pending JS exception across statements.
- **Builtin registry:** `crates/ln-runtime/src/modules.rs` is the single registry of embedded
  `node:*`, `internal/*`, and `onde:*` modules. Update it whenever adding/renaming files in `js/`.
- **Host primitives:** Organized per subsystem under `crates/ln-runtime/src/host/` (`buffer`,
  `codec`, `crypto`, `dns`, `ffi`, `fs`, `loop_sources`, `lz4`, `net`, `proc`, `signal`, `sqlite`,
  `stdio`, `text`, `worker`, `zlib`, `zstd`).
- **Build-time JS bundling:** `crates/ln-runtime/build.rs` minifies `js/` with `oxc` (no name
  mangling) into `OUT_DIR/js/` and embeds LZ4-compressed bytecode on 64-bit LE release builds
  (ADR-0015). Escape hatches: `ONDE_NO_MINIFY=1`, `ONDE_MINIFY_VERBOSE=1`.
- **Feature unification warning:** Build `ln-cli`, `ondec`, and `ln-embed` in **separate** `cargo`
  invocations (as `Makefile` and `scripts/build-sdk.sh` do). Building them in one command unifies
  `ln-cli`'s default features into `libonde.a`.
- **Vendored engine:** `Cargo.toml` patches `rquickjs-sys` to `vendor/rquickjs-sys`. See
  [vendor/AGENTS.md](../vendor/AGENTS.md) before touching engine C code or bindings.
- **Permissions:** Gate new host capabilities in Rust below JS stdlib via `ln-perm`; never expose
  privileged loader reads on `__ln_host`.
- **Optional modules:** When a compiled-out feature module is required, return the error naming
  the missing feature flag (tested by `./test/features/run.sh`).

## Verification

```sh
cargo test --all
cargo clippy --all-targets -- -D warnings
cargo fmt --all -- --check
cargo build -p ln-cli --no-default-features
```
