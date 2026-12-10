# Upstream Node sweep

The second corpus: Node's own test suite, pinned, selected, classified and scored. The design
contract is [`docs/compat-sweep-plan.md`](../../docs/plans/compat-sweep-plan.md); this directory is its P1
harness. The recorded corpus in `test/conformance/` stays the semantic authority. This sweep is
evidence about coverage, and `guard.txt` is its gate. The first run and its clusters are
recorded in [`docs/research/node-sweep-2026-11-29.md`](../../docs/research/node-sweep-2026-11-29.md).

## Run it

```sh
# advisory local run (what `make sweep` does); needs target/debug/onde
make sweep

# deterministic sample while iterating on the harness
node test/upstream/run.mjs --suite parallel --limit 100 --report-dir target/sweep/smoke

# full run; downloads and verifies the pinned tarball if it is not cached
node test/upstream/run.mjs --advisory --onde target/debug/onde
```

The tarball is fetched from `node.lock` into `target/sweep/`, verified by SHA-256 and size, and
extracted once into `target/sweep/node-src/`. A `.onde-lock` stamp in that tree records the hash, so
a stale tree is re-extracted. For offline CI, point `ONDE_NODE_TARBALL` at a pre-seeded archive; its
hash is still verified. `node --version` must equal the lock version or the run aborts.

The runner needs no npm packages. It uses Node built-ins plus the system `tar` for `.tar.xz`.

## What the numbers mean

Every case gets exactly one status:

| Status           | Meaning                                                                  | Green? |
| ---------------- | ------------------------------------------------------------------------ | ------ |
| `pass`           | exit 0, no skip marker                                                   | yes    |
| `skip-test`      | the case skipped itself (`1..0`, `# Skipped`, Node's `# SKIP`)           | no     |
| `skip-ledger`    | excluded by Node's `.status` or an `unsupported`/`platform` ledger entry | no     |
| `skip-flag`      | its `// Flags:` line names a flag onde cannot honour                     | no     |
| `skip-internals` | reached `ERR_ONDE_NO_INTERNALS` from the internal-binding shim           | no     |
| `fail`           | ran and failed; an unledgered failure is unexplained                     | no     |
| `timeout`        | exceeded the `--timeout` bound (default 60 s; SIGTERM, then SIGKILL)     | no     |
| `harness`        | the runner could not run the case; always fails the run                  | n/a    |

`summary.md` reports selected, green, each skip class, fail, timeout and harness by suite. Pass rate
is green divided by runnable cases: selected minus every skip status. For example, 100 selected with
15 skip-flag and 40 pass is a 47.1% pass rate over 85 runnable cases, not 40%.

`triage.md` clusters failures by normalised signature: the first non-empty stderr line (else stdout)
after skipping runner framing, source excerpts and caret markers, with paths, ports and numbers
replaced by placeholders. It suggests a ledger class. That is the file a human works from.

Each line of `results.jsonl` is one case:

```json
{
  "case": "test/parallel/test-fs-read.js",
  "suite": "parallel",
  "status": "pass",
  "flags": [],
  "dropped": [],
  "exit": 0,
  "ms": 412,
  "oracle": null,
  "signature": null,
  "os": "darwin"
}
```

`flags` are tokens forwarded to onde; `dropped` are `ignore`-class flags; `excluded` are the flags
that made a case `skip-flag`. A failure may also carry `retried`, `flaky`, `oracle` (`"pass"` or
`"fail"`), and the ledger `class`/`ref` that explains it. Non-pass records carry the first 4 KiB of
`stdout`/`stderr`, so a signature can be traced to a call without re-running the case.

## Ledger and guard

`status/<suite>.json` is a JSON array of entries:

```json
{
  "glob": "test/parallel/test-vm-*.js",
  "class": "unsupported",
  "reason": "vm is a 1.0 non-goal (compat D6)",
  "ref": "D6",
  "since": "2026-11-29"
}
```

`unsupported` and `platform` exclude a case; `gap`, `divergence` and `flaky` annotate a case that
still runs, so its result is explained whatever it is. `unsupported` and `divergence` need a `ref`;
a `divergence` ref must be a `D` number that exists in `docs/compat.md`. Every glob must match at
least one case. Lint failures are fatal even under `--advisory`; `harness` is never a ledger class.

`guard.txt` is the gate, one case path per line relative to `target/sweep/node-src/`. A guard case
that is not `pass` fails a non-advisory run. `--update` rewrites `guard.txt` from the cases that
passed in the current run, preserving its comment header; review the diff before committing.

## Advisory state

Until P3 triage completes, `make sweep` passes `--advisory`. Guard, regression, unexplained and
`--min-pass` findings are reported but do not change the exit code. Ledger-lint and `harness`
failures always exit non-zero, because those are defects in the measurement, not findings about
onde. `make sweep-release` omits `--advisory` and requires `--min-pass 600`.

## Flags

The `// Flags:` header is mapped explicitly; there is no pass-through. `pass` flags are forwarded
(`--max-old-space-size`, `--permission` + onde's `--allow-*`, `--async-stack-traces`), `ignore`
flags are recorded in `dropped`, and `exclude` flags make the case `skip-flag`. `ignore` is only for
flags that cannot change what a case observes (warning and source-map presentation, switches for
features onde lacks); a flag that changes rejection policy, DNS order, TLS bounds, resolution, V8
GC/tuning or the async-context model is `exclude`, because a pass obtained without it would be
meaningless. Node's boolean `--allow-child-process` is excluded too: onde names each command. An
unmapped flag aborts the run and names the file.

Files that import `node:test` are run with `onde --test <file>`, because onde does not auto-run them
outside that flag (D71).

## Known differences

- Upstream `test/common/index.js` references the bare global `fetch`. onde does not have it (M11),
  so the harness applies one idempotent adaptation to that file after extraction and records
  `adaptations: ["common-fetch"]` in `summary.md`. This is the only upstream edit, and it is visible
  in every report.
- `NODE_TEST_KNOWN_GLOBALS=0` is exported to every child. onde installs `process`, `console`, `URL`,
  `Buffer`, `EventTarget` and friends as enumerable globals, so `common`'s exit-time leak check would
  otherwise fail every case. The enumerability gap gets its own `D` entry; this is Node's documented
  escape hatch for embedders.
- `TEST_THREAD_ID` (or `TEST_SERIAL_ID` for `sequential`) and `NODE_TEST_DIR=target/sweep/tmp` are
  exported per job/case, matching Node's runner, so `test/common/tmpdir.js` isolates `.tmp.<id>`.
  `NODE_OPTIONS` is cleared.

## Environment

| Variable            | Effect                                                                          |
| ------------------- | ------------------------------------------------------------------------------- |
| `ONDE_NODE_TARBALL` | pre-seeded archive; SHA-256 is still checked                                    |
| `ONDE`              | onde binary when `--onde` is not given                                          |
| `ONDE_SWEEP_MODE`   | `debug` or `release` for `$mode` in Node `.status` sections (default `release`) |

## Options

```
--onde PATH        onde binary (default: $ONDE or target/debug/onde)
--jobs N           cases in flight, parallel suites only (default: 4)
--suite NAME       parallel, sequential, es-module, or all (repeatable)
--filter TEXT      case-path substring, or a * / ? glob
--oracle           rerun fail/timeout cases under the pinned node
--baseline FILE    previous results.jsonl, for regressions and new passes
--advisory         report gate violations without failing (lint/harness still fatal)
--min-pass N       require at least N green cases
--limit N          stop after N selected cases
--timeout MS       per-case wall-clock bound (default: 60000)
--report-dir DIR   output directory (default: target/sweep)
--update           rewrite guard.txt from the current passes
--dry-run          select and lint only; execute nothing
```

`sequential` always runs with one job. A `fail` is retried once; a retry that passes makes the case
`pass` with `flaky: true`. A `timeout` is not retried: a hung case already cost the whole bound, and
retrying doubles it. The milestone run uses `--timeout 20000`; the default stays 60 s. The oracle
runs only for a final `fail` or `timeout`, and `--oracle` opts in.
