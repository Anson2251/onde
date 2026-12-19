# `js/` — Embedded JavaScript Stdlib Guide

`js/` holds the user-visible Node.js and `onde:` API surface implemented in JavaScript. Read
[js/README.md](README.md) for the full `__ln_host` / `__ln_loader` tables and
[docs/reference/compat.md](../docs/reference/compat.md) for compatibility expectations.

## Layout

- `bootstrap.js` — startup install order: captures `__ln_loader`, freezes `__ln_host`, installs
  `events`/`process`/globals, initializes `internal/loader`, then deletes `__ln_loader`.
- `lib/*.js` — public `node:*` builtins (`fs`, `stream`, `http`, `net`, `sqlite`, `worker_threads`,
  `child_process`, `test`, `stream-web`, …) and `onde:*` modules (`ffi`, `loop`, `lz4`, `plugin`,
  `zstd`).
- `lib/internal/*.js` — internal helpers. `internal/errors.js` and `internal/bytes.js` are leaf
  helpers (no syscalls, no engine access; `errors` requires nothing, `bytes` requires only `errors`).
- `vendor/` — byte-identical pinned third-party files (`web-streams-polyfill`, `dc-browser`) with
  upstream `LICENSE` and `README.md`. **Do not patch files under `js/vendor/`**; replace wholesale
  when updating a pin.

## Module Rules

- Every file in `js/lib/` must be a **CommonJS module**: `"use strict";`, `module.exports = ...`,
  no `import`/`export` syntax, no top-level `await`.
- Stdlib modules may `require()` sibling builtins by bare name (e.g. `require("events")`) or
  relative path within `js/lib/`.
- Adding, renaming, or removing any file in `js/lib/` requires updating the registry in
  `crates/ln-runtime/src/modules.rs`.
- `onde:*` modules (like `ffi.js`) are registered in the `onde:` table, not as bare `node:` names.
- Never reach into engine internals from `js/`, and never put scheduler/loop policy solely in JS.

## Security Boundary: `__ln_host` vs `__ln_loader`

- `globalThis.__ln_host` is frozen and captured at load time; it is an internal seam, not public API.
- `globalThis.__ln_loader` holds privileged `readSource` / `readData` / `evalCjs` primitives and is
  **deleted** by `bootstrap.js` after installing `internal/loader`. Do not move file-read primitives
  onto `__ln_host` (ADR-0011 §5.4.1).

## Build-Time Minification & Names

`crates/ln-runtime/build.rs` parses and compresses every file in `js/` using `oxc` **without name
mangling** (class/function names are part of the Node API and stack traces). Set `ONDE_NO_MINIFY=1`
to bundle verbatim when debugging a minifier issue, or `ONDE_MINIFY_VERBOSE=1` for byte counts.

## Linting & Formatting

`.oxlintrc.json` applies a **strict override** to `js/` beyond default `correctness`:

- Enforced: `no-undef` (with `env.node` and `__ln_host`), `no-shadow`, `block-scoped-var`,
  `no-extend-native`, `no-unmodified-loop-condition`, `no-var`, `prefer-const`,
  `unicorn/no-array-sort`, `unicorn/no-instanceof-builtins`, `oxc/no-accumulating-spread`.
- Deliberately off in `js/`: `no-underscore-dangle`, `no-await-in-loop`,
  `unicorn/prefer-add-event-listener`, `typescript/no-extraneous-class`, and `no-useless-return`
  (explicit `return;` terminates dispatcher switch cases).

Run `make lint` (or `pnpx oxlint@1.95.0 --deny-warnings js test`) and `make fmt`.
Local dev prefers `pnpm` to run `oxlint`; do **not** run `pnpm` inside a sandboxed environment.

## Testing

```sh
./test/js/run.sh          # runs test/js/lib/*.test.js on BOTH node and onde + *.oracle.js on node
```

`test/js/host-shim.js` lets stdlib modules run under plain `node`. Native fast-paths like
`__ln_host.buffer` / `__ln_host.text` are optional; keep JS fallbacks working for the Node oracle.

When changing observable behavior or closing/introducing a gap, update
[docs/reference/compat.md](../docs/reference/compat.md) (see [docs/AGENTS.md](../docs/AGENTS.md)).
