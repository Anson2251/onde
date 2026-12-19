# Testing Methodology

`onde` verifies Node.js compatibility and runtime invariants across several complementary layers,
each with a distinct contract and failure mode. Start with [test/AGENTS.md](AGENTS.md) for the suite
index and commands.

## Core Principles

1. **Oracle-grounded parity:** Expectations for Node-compatible behavior are recorded from and
   diffed against an **official Node.js build** (never from `onde` itself, except under
   `test/conformance/divergences/`).
2. **Determinism over wall-clock timing:** Scheduler and engine ordering are tested with fake clocks
   and scripted completions in Rust (`ln-sched`, `ln-engine`). Integration suites assert exact
   ordering only where Node itself is deterministic.
3. **Stdout + exit code as the diff contract:** V8 and QuickJS produce different stack frame text
   (`Module._compile` vs `<eval>`), so corpus and differential harnesses compare ordered stdout and
   exit code byte-for-byte. Error rendering and stderr formatting are tested by Rust unit/CLI tests.
4. **Honest divergences:** Intentional differences from Node are isolated in
   `test/conformance/divergences/`, cite a `D`-number from
   [docs/reference/compat.md](../docs/reference/compat.md), and are excluded from differential runs.
5. **Test what ships:** Release-artifact suites (`standalone/`, `features/`) execute the built
   binaries and SDK bundle rather than rebuilding under cargo test defaults.

## Testing Layers

| Layer | Location | How It Proves Correctness |
| --- | --- | --- |
| Rust unit & integration | `crates/*/src`, `crates/*/tests` | Pure-policy scheduler (`ln-sched`), resolver (`ln-modules`), sans-I/O HTTP (`ln-http`), engine job queue (`ln-engine`), permission matcher (`ln-perm`), CLI/compile cache (`ln-cli`), `ondec` |
| Dual-runtime JS stdlib | `test/js/` | `*.test.js` runs our `js/lib/*.js` via `host-shim.js` under **both** `node` and `onde`; `*.oracle.js` compares our module directly against Node's builtin under `node` |
| Recorded conformance corpus | `test/conformance/` | 262 cases (`<case>.expected` = stdout lines + `exit:<code>`). `RUN=node` confirms expectations still match Node; `REGEN=1 RUN=node` re-records |
| Live differential | `test/differential.sh` | Runs non-divergence, non-`.nodiff` conformance cases under both `node` and `onde` and diffs stdout + exit code directly |
| `node:test` pilot | `test/node-test/` | Runs identical `node:test` files under `node --test --test-concurrency=1` and `onde --test`, comparing normalized transcripts |
| Module smoke | `test/smoke/` | Generates 30 CJS + 10 ESM packages and checks resolution parity across both runtimes |
| Native & host acceptance | `ffi/`, `loop/`, `plugins/`, `perm/`, `proc/`, `async/`, `programs/`, `diag/` | Verifies `onde`-specific capabilities, C ABI/layout oracles, permission gates, process/worker IPC, ALS matrix, and diagnostics |
| Build & artifact matrices | `features/`, `standalone/` | Asserts compiled-out features report their missing flag; drives released `ondec` + SDK bundle after deleting source/SDK copies |
| Performance & stability | `net/`, `stress/`, `soak/`, `bench/` | Opt-in suites for throughput, fd leaks, slowloris, cold start, and timer RSS stability |
| Upstream Node sweep | `test/upstream/` | Pinned Node test suite (`node.lock`, `guard.txt`, `status/`) for coverage tracking — advisory in dev (`make sweep`), gated in release (`make sweep-release`, `--min-pass 600`) |

The conformance corpus remains the semantic authority; the upstream sweep measures broader
coverage and regressions without replacing focused cases.

## Reference Node Build (Important for `Buffer`)

Harnesses that invoke `node` (`test/conformance/`, `test/differential.sh`, `test/js/`,
`test/node-test/`, `test/smoke/`, `test/upstream/`) assume an **official Node.js build** from
`nodejs.org` (tarball, `nvm`, or CI's `setup-node`).

Distributor builds can diverge in ways that break exact edge assertions. In particular, Homebrew's
`node` links `--shared-simdutf`, which changes legacy UTF-16→Latin-1 code-unit masking in `Buffer`:

```sh
node -e 'const { Buffer } = require("node:buffer"); console.log(Buffer.from("QU\u0161JD", "base64").toString("hex"))'
# Official nodejs.org tarball (pinned behavior): 414689
# Homebrew node (--shared-simdutf):              414243
```

If a `Buffer` test differs from `node`:

1. **Always re-verify against an official `nodejs.org` tarball** before changing `onde`'s codec or
   updating any `.expected` file.
2. Note that `test/node-test/run.sh` probes this edge and skips `buffer-codec-edges.test.js` when
   the `node` on `PATH` lacks it rather than failing on a non-official reference build.

## Handling Timing-Dependent & Divergent Cases

- **`.nodiff` marker:** If Node's own output varies with wall-clock timing (for example, a clamped
  `0 ms` timer racing top-level `setImmediate`), add `<case>.nodiff` with a comment explaining why.
  `RUN=node` and `test/differential.sh` skip it while `onde` still enforces its deterministic rule.
- **Deliberate divergences:** Put the smallest isolating case in `test/conformance/divergences/`,
  cite its `D`-number from [compat.md](../docs/reference/compat.md), and record expectations with:
  ```sh
  SUITES=divergences RECORD_DIVERGENCES=1 REGEN=1 ./test/conformance/run.sh
  ```
- **Never regenerate standard expectations from `onde`.** Always use `REGEN=1 RUN=node` with an
  official Node build.

## Choosing Where a New Test Belongs

| Change | Add Test To |
| --- | --- |
| Scheduler, resolver, HTTP codec, error table, permission rule, engine hook | Crate unit/integration tests (`crates/<crate>/tests/`) |
| JS stdlib API in `js/lib/` | `test/js/lib/<name>.test.js` (and `<name>.oracle.js` if diffing a Node builtin) |
| Node-compatible runtime behavior or bugfix | Smallest isolating case in `test/conformance/<suite>/` + `.expected` |
| Intentional divergence from Node | `test/conformance/divergences/` + entry in `docs/reference/compat.md` |
| `node:test` parity | `test/node-test/*.test.js` |
| `onde:ffi` / `onde:loop` / `onde:plugin` / `--permission` | Corresponding suite directory (`ffi/`, `loop/`, `plugins/`, `perm/`) |
| Feature flag or `ondec` packaging behavior | `test/features/` or `test/standalone/` |
| Native plugin (`@onde/gui-iup`, `@onde/litehtml`) | Plugin's own `packages/<name>/test/` |

## Workflow & Verification

- Use `./test/run.sh --list` to inspect suites, `make test` for the default 15 suites, and
  `make test SKIP=ffi,proc` for fast local iteration.
- When diagnosing a conformance mismatch, run the single suite (`SUITES=stdlib ./test/conformance/run.sh`)
  and compare with `RUN=node` on an official Node build.
- Keep JS under `test/` clean with `make lint` and `make fmt` (note: local dev prefers `pnpm` for
  `oxlint`; do **not** run `pnpm` inside a sandboxed environment).
- In CI, `scripts/bundle-env.sh` points downstream test jobs at the published release bundle and
  feature-variant binaries so no test job rebuilds the runtime with mismatched features.
