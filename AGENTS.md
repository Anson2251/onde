# `onde` (`lite-node`) — Agent Guide

`onde` is a compact, Node-compatible JavaScript runtime built on a patched **quickjs-ng 0.17.0**
engine and a **Rust** host (MSRV 1.89, edition 2021). It ships:

- **`onde`** (`crates/ln-cli`) — CLI runtime with Node module resolution (`require`, `import`,
  `exports`/`imports` maps), core `node:*` modules, `onde:*` extensions, opt-in `--permission`
  sandboxing, `onde:ffi`, `node:sqlite`, and an interactive REPL (`ln-repl`).
- **`ondec`** (`crates/ondec`) — standalone deployment compiler linking JS apps with `libonde`.
- **`tuckbox`** (`tuckbox/`) — TypeScript npm-compatible package and local `.tar.zst` plugin manager.
- **First-party native plugins** (`packages/`) — `@onde/gui-iup` (IUP 4.1.0 desktop GUI) and
  `@onde/litehtml` (LiteHTML + tiny-skia HTML renderer).
- **Documentation & site** (`docs/`, `site/`) — Astro + Starlight site backed directly by `docs/`.

## Start Here: Read Directory `AGENTS.md` Files

Before editing files in any subdirectory, **read that directory's `AGENTS.md` first**:

| Directory | Guide | Covers |
| --- | --- | --- |
| `crates/` | [crates/AGENTS.md](crates/AGENTS.md) | 18 Rust crates, isolate model, boundaries, feature flags |
| `js/` | [js/AGENTS.md](js/AGENTS.md) | Embedded CJS stdlib, `__ln_host`/`__ln_loader`, oxlint rules |
| `docs/` | [docs/AGENTS.md](docs/AGENTS.md) | Specs, ADRs, **mandatory doc-sync rules** |
| `test/` | [test/AGENTS.md](test/AGENTS.md) | Default/opt-in suites, official `node` requirement, sweep |
| `vendor/` | [vendor/AGENTS.md](vendor/AGENTS.md) | Vendored `rquickjs-sys`, `job-queue-hook.patch`, rebase policy |
| `packages/` | [packages/AGENTS.md](packages/AGENTS.md) | `@onde/gui-iup` and `@onde/litehtml` native plugins |
| `tuckbox/` | [tuckbox/AGENTS.md](tuckbox/AGENTS.md) | Package/plugin manager (separate pnpm project) |
| `site/` | [site/AGENTS.md](site/AGENTS.md) | Astro/Starlight site & how it ingests `docs/` |
| `examples/` | [examples/AGENTS.md](examples/AGENTS.md) | Tracked example apps and plugin install artifacts |

## Follow the Documents

`docs/` is the project's design and compatibility contract — **read and follow it**:

- **Architecture & boundaries:** [docs/internals/architecture.md](docs/internals/architecture.md)
- **Normative contracts:** [docs/spec/README.md](docs/spec/README.md) (RFC-2119 specs)
- **Design decisions:** [docs/adr/README.md](docs/adr/README.md) (ADR-0001 through ADR-0019)
- **Compatibility & divergences:** [docs/reference/compat.md](docs/reference/compat.md)
- **Roadmap & plans:** [docs/roadmap.md](docs/roadmap.md), [docs/plans/README.md](docs/plans/README.md)

Do not invent behavior that contradicts an accepted ADR or spec without updating the doc and
justifying the change. Whenever code changes alter documented APIs, flags, crate boundaries, or
divergences, **update the matching docs in the same change** — see [docs/AGENTS.md](docs/AGENTS.md).

## Common Commands

```sh
make build            # cargo build (debug workspace)
make release          # release onde, ondec, libonde.a (built separately)
make test             # default suites via ./test/run.sh (SKIP=ffi,proc to skip)
make test-all         # default + opt-in suites (net, standalone, stress, soak)
make lint             # rustfmt check, clippy -D warnings, oxlint, oxfmt
make fmt              # format Rust + js/ + test/
make check            # make lint && make test
make sdk              # host SDK bundle under dist/sdk/<version>/<tuple>/
make variants         # feature-flag release binaries under dist/variants/
make sweep            # advisory upstream Node test sweep (needs target/debug/onde)
```

Optional Cargo features (all enabled by default on `ln-cli`): `node-net`, `node-tls` (implies
`node-net`), `node-crypto`, `node-sqlite`, `ffi`, `node-zlib`, `repl`, `zstd`. Payload decoder
features for `ln-embed`: `zlib-payload`, `zstd-payload`.

## Global Rules

- **Whitespace & style:** `.editorconfig` owns indentation, line endings, and 100-column width.
  `rustfmt` defaults match it; `.oxfmtrc.json` ignores `tuckbox/`, `vendor/`, `js/vendor/`, `target/`.
- **Single-thread isolates:** One isolate = one OS thread = one `JSRuntime`. Never send a `JSValue`
  across threads; only owned Rust payloads cross via completion channels.
- **Explicit non-goals (1.0):** N-API native addons, `vm`, `cluster`, `inspector`, full `Intl`,
  and the browser `WebAssembly` global.
- **Leave generated/untracked paths alone:** Do not commit or edit `/target`, `/dist`, `.tuckbox/`,
  or unrelated untracked experiments.
- **CI scripts:** `scripts/build-sdk.sh` builds the host SDK bundle; `scripts/bundle-env.sh`
  exports bundle paths in CI.
- **Tooling (`pnpm` / `oxlint`):** Local dev prefers `pnpm` (e.g. `pnpm exec oxlint` / `pnpx oxlint`)
  to run `oxlint` (note `Makefile` checks `pnpx` before `npx`). Do **not** run `pnpm` inside a
  sandboxed environment.
- **Reference Node (`Buffer` checks):** If `Buffer` behavior differs from `node`, verify with an
  **official `nodejs.org` tarball** — Homebrew's `node` can behave differently (e.g. `--shared-simdutf`
  changes legacy base64/hex code-unit masking). See [test/TESTING.md](test/TESTING.md).
