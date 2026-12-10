# Node compatibility sweep (M9)

**Status: in progress (2026-12-08) — P0 and P1 landed, all three suites run on release (`792` green, `792` guarded in `guard.txt`), gate still `--advisory` pending full ledger triage and the CI job.** Latest run notes live in [node-sweep-2026-11-29.md](../research/node-sweep-2026-11-29.md).

M9's exit criterion 7 asks for 600+ Node conformance tests green. The hand-written corpus in
`test/conformance/` (253 cases) is the contract for behaviour onde has already decided; it cannot
grow fast enough to be the whole answer, and it is biased toward what we thought to test. This plan
adds a second, external corpus: **Node's own test suite**, pinned, classified, and scored.

The design follows the same split the rest of the repo uses: the recorded corpus stays the
authority on semantics, and the upstream suite is evidence about coverage. A failure is only a bug
once it has been classified; a pass is only a guarantee once it is in the guard list.

## 1. Decisions

| ID | Decision | Why |
|---|---|---|
| S1 | Pin **node-v26.13.1** | It is what the benchmarks and the recorded expectations already target (README, `test/conformance/README.md`), and M9 moved `process.version` to the same pin (D34), so the suite and the claim agree. |
| S2 | Fetch the tarball on demand; never vendor the suite | `test/` is 98 MB and 9,498 files. A version + SHA-256 lock is reproducible without bloating the repo. |
| S3 | Never edit an upstream file, with one recorded exception | Shims are installed beside the suite (`test/node_modules/`), so the corpus stays byte-identical to the pinned release. The exception is the `fetch` reference in `test/common/index.js` (§5): an exact-match, hash-guarded patch that is reported in every run. Everything else that needs adaptation is either a shim or a runtime fix. |
| S4 | Every non-pass lives in a ledger with a reason | "Expected to fail" must be data, reviewed like a test, not a comment in a script. |
| S5 | `guard.txt` is the gate; the pass count is a report | Prevents a fix from silently regressing an upstream case, and keeps the 600-test target honest. |
| S6 | The oracle runs lazily: only when onde fails | Doubling 6,300 runs would cost more than it tells us; an onde failure is the only time "does Node pass this too?" changes the classification. |
| S7 | The runner is a dev-only Node script, no dependencies | It has to parse Node's `.status` grammar and emit JSON. Node is already a requirement of `test/js/run.sh`; adding a package tree to a 7.6 MB runtime is not. |
| S8 | The sweep is not part of `make test` | It downloads 63 MB and runs for tens of minutes. `make sweep` is explicit; CI gives it a nightly/manual job. |

## 2. What the corpus is

Measured from the pinned tarball (`node-v26.13.1.tar.xz`, 63,411,840 bytes,
sha256 `a7f6204ff63b6a2cd274d48903285abb86ed53a99070e532d4c2fd787457d9e6`):

| | |
|---|---:|
| `test/` extracted | 98 MB |
| entries under `test/` | 14,007 |
| JS/`.mjs`/`.cjs` files | 9,498 |
| `test/parallel` | 5,035 (4,494 `.js`, 541 `.mjs`) |
| `test/es-module` | 248 |
| `test/sequential` | 127 |
| other suite dirs (`wpt`, `message`, `abort`, …) | 836 |
| `fixtures/`, `common/`, native-addon trees | 3,252 |

The three suites this plan selects in P2–P3 are ≈5,400 case files, an order of magnitude more than
the current corpus. It is not a drop-in conformance suite:

- 393 `parallel` files declare `--expose-internals` in their `Flags:` header; 139 require `vm`, 124
  `inspector`, 109 `v8`/`--expose-gc`, 118 `--experimental-vfs` — all non-goals or absent surface.
- 348 `parallel` files use `spawnSync`/`execSync`, which onde does not implement (D50); 514 spawn
  `process.execPath`.
- `test/common/index.js` reads `process.config.variables` on load (now provided, D82), and its
  bare `fetch` reference needs the one patch in §5.
- Node's runner passes each file's `// Flags:` header to the binary; onde rejects unknown options.

So the realistic target is a **scored subset**, not 5,400 greens. The number that matters is: how
many upstream cases pass, and is every other one explained.

## 3. Layout

```
test/upstream/
  README.md                 how to run it, what the numbers mean
  node.lock                 version, URL, SHA-256, extracted paths
  run.mjs                   fetch, select, execute, classify, report
  status/
    parallel.json           ledger entries for test/parallel
    sequential.json
    es-module.json
  guard.txt                 upstream cases that must keep passing (one path per line)
  shims/
    internal/test/binding.js
    internal/tty.js
```

Everything the sweep produces goes under `target/sweep/` (already gitignored by `/target`):
`node-src/` (extracted tarball), `results.jsonl`, `summary.md`, `triage.md`.

## 4. Fetch and pin

`node.lock` is the only place a version appears:

```json
{
  "version": "v26.13.1",
  "url": "https://nodejs.org/dist/v26.13.1/node-v26.13.1.tar.xz",
  "sha256": "a7f6204ff63b6a2cd274d48903285abb86ed53a99070e532d4c2fd787457d9e6",
  "bytes": 63411840,
  "paths": ["node-v26.13.1/test", "node-v26.13.1/LICENSE"]
}
```

`run.mjs` extracts into `target/sweep/node-src/`, verifies the SHA-256 after download, and
short-circuits when the extracted tree is already present. `ONDE_NODE_TARBALL=/path/to.tar.xz`
uses a pre-seeded file (offline CI, or a mirror), still verifying the hash. A verified extraction
is marked with a stamp file naming the lock's hash, so a stale tree is never trusted.

The oracle binary is pinned too: `node --version` must equal the lock's version, or the run aborts.
A 26.13.1 suite classified against a 24.x oracle is not a measurement.

## 5. Making `test/common` loadable

Three P0 compat fixes are prerequisites, because `common/index.js` reads them while it is being
parsed, before any shim can run:

1. **`process.config`** (`js/lib/process.js`). Node's documented
   object, populated with onde's honest build facts: `variables.v8_enable_i18n_support = 0`
   (no full Intl), `v8_enable_temporal_support = 0`, `v8_enable_sandbox = 0`, `node_shared = 0`,
   `node_use_openssl = 0`, `node_use_ffi = <ffi feature>`, `asan = 0`, `ubsan = 0`,
   `target_defaults.default_configuration = <debug|release>`. The rest of the keys `common` reads
   (`icu_gyp_path`, `icu_small`, `shlib_suffix`, `node_use_lief`, `node_shared_openssl`,
   `single_executable_application`, `want_separate_host_toolset`, `v8_use_perfetto`) are present at
   their false/empty values, so a feature probe gets `false`, not `undefined`.
2. **`process.features`**. `inspector: false`, `cached_builtins: false`,
   `openssl_is_boringssl: false`, `debug: <profile>`, `ffi: <feature>`; 17 parallel files (34
   references) gate on `features.inspector` alone.
3. **`net.get/setDefaultAutoSelectFamily*`** (absent until M9). `common` calls
   `setDefaultAutoSelectFamilyAttemptTimeout(getDefaultAutoSelectFamilyAttemptTimeout() * 5)` at
   load. The four functions validate like Node and are otherwise inert (D83).

The build facts come from one host object (`host.features`, plus `host.profile` for the
configuration), not from JS guessing at which module compiled in. All three are public-API gaps
recorded as D82/D83 with asserting cases, independent of the sweep.

With those in place, `common/index.js` loads using only public modules. It reaches
`internal/test/binding` only when `NODE_TEST_WITH_ASYNC_HOOKS` is set (the runner does not set it),
and `internal/tty` from `common/assertSnapshot.js`. Two stubs are installed as
`target/sweep/node-src/test/node_modules/internal/`:

| Shim | Behaviour |
|---|---|
| `internal/test/binding` | `internalBinding(name)` throws `ERR_ONDE_NO_INTERNALS` naming the binding. A case that requires Node internals directly gets that signature instead of a resolution error, and the classifier maps it to `skip-internals`. |
| `internal/tty` | `getColorDepth() → 1`, `hasColors() → false`. |

Nothing else is shimmed. A test requiring `internal/fs` or `primordials` fails loud and is
classified `skip-internals`; that is the honest answer, not a gap in the harness.

Two adaptations cannot be shims:

- **`fetch` in `common`.** `test/common/index.js` puts the bare global `fetch` into its
  `knownGlobals` set. onde has no `fetch` (M11), and an undeclared identifier throws
  `ReferenceError` before the module finishes loading. After extraction the harness applies one
  exact-match, idempotent patch:

  ```
  -  structuredClone,
  -  fetch,
  +  structuredClone,
  +  ...(typeof fetch === "function" ? [fetch] : []),
   ]);
  ```

  If the pattern is absent and the patched form is not already present, the run aborts; the
  adaptation is listed in `summary.md`. This is the only edit to an upstream file (S3).
- **The global-leak check.** `common` fails every case at exit when `for...in globalThis` sees a
  value outside `knownGlobals`. onde installs its globals by assignment, so they are enumerable
  where Node's are not (D84); the harness sets `NODE_TEST_KNOWN_GLOBALS=0`, Node's documented
  embedder escape hatch, and records the difference. Fixing enumerability is an M9 follow-up.

## 6. Selection

For each suite, in order:

1. Node's own `.status` files (`prefix parallel`, platform sections, `name: SKIP`) are honoured
   first. Our ledger cannot un-skip what upstream says is broken or flaky.
2. `test/upstream/status/<suite>.json` then applies. Every entry names one class: `unsupported`
   (1.0 non-goal) and `platform` (OS-specific) exclude the case; `gap` (onde should pass it;
   tracked work), `divergence` (deliberate, needs a D-number) and `flaky` annotate a case that
   still runs, so its result is explained whatever it is. `harness` is never a ledger entry: a
   runner bug fails the run.
3. `guard.txt` is a list of case paths, not a filter: a guard case that does not run is a failure.

A case is selected iff it is a runnable file at the suite root (not `fixtures/`, not `common/`,
not a `.status` or golden file) and no rule above excludes it. Paths in the ledger and in
`guard.txt` are relative to the extracted suite root (`target/sweep/node-src/`), e.g.
`test/parallel/test-fs-read.js`.

The ledger is linted on every run: each `unsupported`/`divergence` entry needs a `ref`; a
`divergence` ref must be a D-number that exists in `docs/compat.md`; every glob must match at
least one case. Stale entries fail the lint, so the ledger cannot rot.

## 7. Flags

Each file's `// Flags:` header is parsed and every flag is mapped explicitly:

| Class | Behaviour | Examples |
|---|---|---|
| `pass` | forwarded to onde | `--max-old-space-size`, `--permission` + `--allow-*`, `--async-stack-traces` |
| `ignore` | dropped, recorded in the result as `flags_dropped` | `--no-warnings`, `--pending-deprecation`, `--enable-source-maps`, `--trace-warnings` |
| `exclude` | the case is classified `skip-flag`, not run | `--expose-internals`, `--expose-gc`, `--allow-natives-syntax`, `--experimental-vm-modules`, `--experimental-vfs`, `--experimental-stream-iter`, `--inspect*`, `--abort-on-uncaught-exception` |

An unmapped flag aborts the run and names the file. Silently dropping a flag that changes exit
semantics is the failure mode that makes a sweep report numbers nobody can trust.

## 8. Execution

| Concern | Rule |
|---|---|
| cwd | `target/sweep/node-src` (Node's own runner uses the repo root; relative `fixtures/` paths depend on it) |
| `node:test` files | 222 parallel cases use `node:test`; onde does not auto-run them outside `--test` (D71), so the runner adds `--test` when the source imports it |
| timeout | 60 s per case by default, `--timeout MS` overrides (the milestone run uses 20 s), SIGKILL after 5 s; the result is status `timeout`, never a crash of the run |
| jobs | `--jobs N`, default 4; `sequential` always runs with `jobs=1`; each job gets its own `TEST_THREAD_ID` |
| retries | one retry on `fail`; a retry that passes is `pass` with `flaky: true`. `timeout` is not retried: it already cost the bound |
| environment | `NODE_TEST_DIR=target/sweep/tmp`, `TEST_THREAD_ID=<job>` (`TEST_SERIAL_ID` for sequential), `TMPDIR` under it, `NODE_OPTIONS` cleared; `test/common/tmpdir.js` derives its `.tmp.<id>` from these, exactly as Node's runner does |
| oracle | on failure, rerun the same command under the pinned `node`; `oracle: "pass"` means the case is onde-only, `"fail"` means upstream is broken or flaky here |
| runner input | `--onde` (or `$ONDE`) names the binary; `make sweep` uses `ONDE` (default `target/debug/onde`) and `make sweep-release` uses `ONDE_RELEASE` (default `target/release/onde`); both fail if absent |

## 9. Classification

Every result gets exactly one status:

| Status | Meaning | Gate effect |
|---|---|---|
| `pass` | exit 0 and no skip marker | green |
| `skip-test` | the test skipped itself (`# Skipped`, `1..0`); recorded with reason | not green |
| `skip-ledger` | excluded by upstream `.status` or an `unsupported`/`platform` ledger entry | not green, cited |
| `skip-flag` | a `Flags:` line carried an excluded flag | not green, cited |
| `skip-internals` | failed on the `ERR_ONDE_NO_INTERNALS` signature | not green, cited |
| `fail` | ran and failed; the ledger must carry `gap`, `divergence` or `flaky`, and `oracle` says whether Node passes it too | not green; unledgered = unexplained |
| `timeout` | exceeded the bound | not green; ledger or bug |
| `harness` | the runner could not run the case | fails the run |

Ledger entry:

```json
{
  "glob": "test/parallel/test-vm-*.js",
  "class": "unsupported",
  "reason": "vm is a 1.0 non-goal (compat D6)",
  "ref": "D6",
  "since": "2026-11-29"
}
```

`gap` entries carry an issue reference in `ref`; they are the sweep's work queue and are reported
by cluster, not one line per case.

## 10. Scoreboard

`target/sweep/results.jsonl`, one record per case:

```json
{"case":"test/parallel/test-fs-read.js","suite":"parallel","status":"pass",
 "flags":[],"dropped":[],"exit":0,"ms":412,"oracle":null,"signature":null}
```

`summary.md` reports by suite: selected, green, skipped (by class), failed, timeout; plus pass rate
over the runnable set and a comparison with the previous run when `--baseline` is given.

`triage.md` clusters failures by `signature` — the first non-empty line of stderr, else of stdout,
with paths, ports and numbers normalised — and prints the top clusters with counts and a suggested
class. That is the document a human works from; nobody triages 4,000 files one at a time.

## 11. Gate

`make sweep` exits non-zero when:

1. a `guard.txt` case is not `pass`;
2. a case that passed in `--baseline` no longer does (regression);
3. an unledgered failure appears (unexplained);
4. the ledger lint fails (stale glob, missing ref, unknown D-number);
5. `--min-pass N` is given and green < N (release checklist uses 600).

Until P3 completes triage, the Makefile target runs with `--advisory`: rules 1–3 and 5 are
reported but not fatal. Ledger-lint failures (rule 4) and `harness` statuses still exit non-zero —
those are defects in the measurement, not findings about onde. CI runs the sweep nightly, uploads
`results.jsonl` and `triage.md`, and does not block PRs. The switch to blocking is a deliberate
change, recorded in this file when it happens.

CI job (`.github/workflows/ci.yml`, `schedule` + `workflow_dispatch`): Ubuntu only, cache keyed by
the lock hash, `cargo build --release -p ln-cli`, then `make sweep ONDE=target/release/onde`
(advisory until the gate flips).

## 12. Workflow

The sweep is a loop, not a report:

1. Run; read `triage.md`.
2. For each cluster: fix onde, mark it expected (`gap`/`flaky`), exclude it (`unsupported`/
   `platform`), or record a divergence (D-number + asserting conformance case, per `compat.md` §5).
3. Any case that now passes and is cheap to keep: add it to `guard.txt`.
4. Re-run; the numbers move.

No upstream file is copied into `test/conformance/`. Promotion is the guard entry plus, only when
the behaviour needs pinning in our own words, a hand-written recorded case.

## 13. Phases

| Phase | Deliverable | Done when |
|---|---|---|
| P0 | `process.config`, `process.features`, `net` autoSelectFamily, their D entries and cases | `onde -e "require('./target/sweep/node-src/test/common')"` loads |
| P1 | lock, fetch, shims, runner, flag map, JSONL/summary/triage | 100-case smoke sample runs and classifies cleanly |
| P2 | full `parallel` run, ledger filled, triage report | every selected case has a status; clusters opened as `gap` |
| P3 | `sequential` + `es-module`, oracle mode, `guard.txt` seeded | guard ≥ 100 green cases |
| P4 | gap fixes, guard grown, CI job, 600 green | criterion 7 met, docs updated |

As of 2026-12-08: P0 and P1 are complete; P2 and P3 have run across all three suites (`751`
`parallel`, `12` `sequential`, `29` `es-module`, `792` guarded in `guard.txt`) clearing the 600-green
figure, while ledger triage (the remaining `parallel` tail plus `sequential.json` and
`es-module.json`), the `--oracle` pass, the Linux CI job, and flipping `make sweep` non-advisory
remain open.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Upstream flakiness is read as onde failure | lazy oracle + one retry + upstream `.status`; `flaky` class |
| Port/tmpdir collisions under `--jobs` | port 0 in most cases, `sequential` at jobs=1, per-job `NODE_TEST_DIR`/`TEST_THREAD_ID` |
| Platform split (macOS dev, Linux CI) | Node's own platform sections; `platform` class; record OS in results |
| The pinned version drifts from the claimed one | the oracle must equal the lock; version-gated skips are triaged as their own cluster (§16) |
| A shim hides a real incompatibility | exactly two internal names are shimmed; anything else fails loud |
| Ledger rot turns the gate green by exclusion | ledger lint: refs, D-numbers, non-matching globs all fail |

## 15. Exit criteria

- A clean checkout runs `make sweep` end to end: fetch verified, shims installed, report written.
- ≥ 600 upstream cases are green and listed in `guard.txt`; the release run uses `--min-pass 600`.
- Every non-pass is excluded by `.status`/ledger or carries a ledger class (`gap`, `divergence`,
  `flaky`, `platform`); zero unexplained; zero stale entries.
- Every `divergence` entry cites a D-number with an asserting test.
- `compat.md` and `roadmap.md` link this plan and record the achieved numbers.

## 16. Open items

- **D34 / `process.version` — settled in M9.** The claim is now `v26.13.1`, the sweep pin, so
  version-gated tests take the same branch under onde and under the oracle. The npm/tooling
  consequences of the move belong to D34's record, not to this harness.
- **`--permission` semantics.** 54 parallel cases exercise Node's model; onde's differs
  deliberately (deny-all default, policy file, mutually exclusive flags). Map what maps, ledger the
  rest as `divergence`.
- **Unknown-flag tolerance.** The runner filters flags today. Whether `onde` should accept
  documented Node flags as no-ops is a CLI-surface decision, not this plan's.
