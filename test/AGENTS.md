# `test/` — Test Harnesses & Verification Guide

`test/run.sh` is the single entry point for the test suites. Run `./test/run.sh --list` to print
the exact suite table and commands. Read [test/TESTING.md](TESTING.md) for the testing methodology
(layers, oracle rules, `.nodiff`, divergences, and where to place new tests).

## Running Suites

```sh
make test                      # default suites (builds target/debug/onde as needed)
./test/run.sh --skip ffi,proc  # skip named suites (validated; typos fail with exit 2)
make test-all                  # default + opt-in suites
make sweep                     # advisory upstream Node suite (needs target/debug/onde)
make sweep-release             # upstream sweep with release gate (--min-pass 600)
```

- **Default suites (15):** `rust` (`cargo test --all`), `js`, `conformance`, `differential`,
  `ffi`, `loop`, `plugins`, `perm`, `proc`, `async`, `programs`, `smoke`, `node-test`, `diag`,
  `features`.
- **Opt-in suites (4):** `net`, `standalone`, `stress`, `soak`.

## Key Harnesses

| Directory / Script | What It Tests |
| --- | --- |
| `conformance/` | Byte-for-byte contract cases (stdout + exit code) against Node-recorded `.expected` files |
| `differential.sh` | Runs conformance cases on both `node` and `onde` and diffs stdout + exit code |
| `js/` | Stdlib unit suites (`*.test.js` on both runtimes) and Node-only `*.oracle.js` |
| `smoke/` | Generates 30 CJS + 10 ESM packages and verifies resolution parity |
| `ffi/` | Builds C fixture + layout oracle; tests `onde:ffi`, `--no-default-features`, and `ffi.load` (needs `libffi-dev` on Linux) |
| `loop/` | `onde:loop` blocking, re-entrancy, and source registration |
| `plugins/` | Plugin loading, manifest/lockfile validation, and `onde:plugin` |
| `perm/` | `--permission` CLI flags, policy files, deny-all, and race checks |
| `proc/` | `child_process`, `worker_threads`, `Atomics`, signals (`FULL=1` runs 1M worker echo) |
| `async/` | `async_hooks`, ALS matrix, leak/retention checks |
| `programs/` | Real programs (`cat`, `wc`, `cp`) |
| `features/` | Feature-flag matrix (`--build <dir>` builds `dist/variants`); `size.sh` measures binary cost |
| `standalone/` | Drives released `ondec` + SDK bundle (expects `ONDEC` & `ONDE_SDK` in CI) |
| `net/` | Throughput, interop, fd leaks, slowloris, cold start (`NET_BENCH_SOFT=1` in CI) |
| `stress/` / `soak/` | Timer create/clear RSS stability and soak runs |
| `upstream/` | Pinned Node test suite sweep (`node.lock`, `guard.txt`, `status/`); see `test/upstream/README.md` |

## Important Gotchas

- **Use an official `node` build:** Oracles, `differential.sh`, and `test/upstream/` compare
  against `node` on `PATH`. If **`Buffer` behavior differs from `node`**, always verify with an
  **official `nodejs.org` tarball** — Homebrew's `node` (`--shared-simdutf`) can behave
  differently (e.g. Latin-1 base64 code-unit masking). Use the official tarball, `nvm`, or CI's
  `setup-node`.
- **Stdout + exit code only:** Corpus cases intentionally do not diff stderr against Node because
  V8 and QuickJS stack frame text differ. Uncaught-error formatting is covered by Rust unit/CLI tests.
- **`.nodiff` marker:** Racing cases (e.g. `divergences/d04`) carry `.nodiff` and are skipped by
  `differential.sh` and `RUN=node ./test/conformance/run.sh`.
- **Self-check the corpus:** `RUN=node ./test/conformance/run.sh` verifies `.expected` files still
  match Node.
- **Formatting & linting:** `make lint` and `make fmt` run `oxlint` and `oxfmt` over `js/` and
  `test/`. Keep new test JS clean under `.oxlintrc.json`. Local dev prefers `pnpm` to run `oxlint`;
  do **not** run `pnpm` inside a sandboxed environment.
