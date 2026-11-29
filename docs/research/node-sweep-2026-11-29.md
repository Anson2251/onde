# First upstream sweep — Node v26.13.1 (2026-11-29)

The first full run of the corpus described in [compat-sweep-plan.md](../compat-sweep-plan.md).
This is a snapshot, not a release gate: it is advisory, the ledger covers only the module-level
non-goals, and most of the remaining failures are a work queue, not a verdict.

```sh
node test/upstream/run.mjs --advisory --suite parallel --jobs 8 --timeout 20000 \
     --onde target/debug/onde --report-dir target/sweep/parallel-1
```

Machine: macOS arm64 (darwin/arm64), debug `onde`, pinned Node v26.13.1 oracle present.
`test/parallel` selects 5,035 case files; `test/sequential` and `test/es-module` were not part of
this run.

## Numbers

|                                   | before ledger | after the 17 unsupported-module entries |
| --------------------------------- | ------------: | --------------------------------------: |
| selected                          |         5,035 |                                   5,035 |
| green                             |           632 |                                     631 |
| runnable (green + fail + timeout) |         2,867 |                                   2,417 |
| pass rate over runnable           |         22.0% |                                   26.1% |
| fail                              |         2,087 |                                   1,640 |
| timeout (20 s)                    |           148 |                                     146 |
| skip (flag, self, ledger)         |         2,168 |                                   2,216 |

`guard.txt` lists the 631 green cases, so the roadmap's 600-case figure is met numerically. The gate
is still advisory because 1,786 failures have no ledger class yet; a non-advisory run would report
them as unexplained.

## Where the failures are

| cluster                                                                          | count | reading                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TypeError: not a function`                                                      |   430 | a long tail of missing APIs, not one bug: `spawnSync`/`execSync` (D50) behind `common.expectSyncExit`, `net.BlockList`/`BoundSocket`, `dns.Resolver`, `process.getActiveResourcesInfo`, `zlib.createGzip`, `Utf8Stream`, `createHistogram` |
| assertion mismatches (`strictEqual` / `deepStrictEqual` / falsy / missing throw) |   471 | mostly `buffer`, `assert`, `async_hooks` and `http` internals; each needs its own case                                                                                                                                                     |
| timeouts                                                                         |   148 | servers and async-hook teardown that never settles; 128 of them are the same 20 s signature                                                                                                                                                |
| `Cannot find module`                                                             |   328 | `vm` 82, `dgram` 82, `cluster` 86, `domain` 48, `v8` 26; plus `repl` and `diagnostics_channel` via both spellings                                                                                                                          |
| `class constructors must be invoked with 'new'`                                  |    56 | onde's `Buffer`/`Event`-family constructors are functions where Node's are classes                                                                                                                                                         |
| `require() of ES Module … not supported`                                         |    48 | D16 (`require(esm)`); classify as divergence                                                                                                                                                                                               |
| `timers/promises` missing                                                        |    44 | module absent                                                                                                                                                                                                                              |
| `common.mustCall` / `mustNotCall` mismatches                                     |    66 | call-count bookkeeping around failures, usually a downstream symptom                                                                                                                                                                       |

## What the run already found and fixed

- `process.version` was `v22.14.0` while the suite and the benchmarks were 26.x (D34).
- `process.config` and `process.features` were empty, so `test/common` failed at `require` (D82).
- `net.get/setDefaultAutoSelectFamily*` were absent; `test/common` calls them at load (D83).
- An async-hooks re-entrancy bug panicked the process: `close` during `destroy` re-entered the
  dispatcher while its `RefCell` was borrowed (`crates/ln-runtime/src/async_hooks.rs`).
- `util.getCallSites` was absent, which broke `common.mustNotCall` everywhere (D85).

## Known limits of this run

- Skip counts are large and partly self-inflicted by honest feature flags: `hasCrypto` is false
  because onde links no OpenSSL, `hasIntl` is false, `hasInspector` is false. Those cases are not
  coverage, even though they are not failures either.
- The oracle was off for the bulk run (it triples the cost of every failure). Failures were
  classified by signature only; rerun a cluster with `--oracle --filter <text>` before calling it
  an onde bug rather than upstream flakiness.
- `test-fs-lchmod.js` chmods itself and died before restoring the mode; the runner now repairs an
  unreadable case file (`EACCES`) instead of failing the whole run.
- The ledger excludes whole module families (HTTP/2, QUIC, DTLS, WASI, inspector, cluster, dgram,
  domain, repl, diagnostics_channel, v8, snapshot, SEA). That is classification of 1.0 non-goals,
  not a passing grade for them.

## Next

1. Split the 430-case tail by actual missing symbol; implement the cheap ones (`spawnSync` is the
   largest single lever, D50) and ledger the rest cluster by cluster.
2. Add `timers/promises` and fix the constructor/class gap in `Buffer` and the event family.
3. Run `sequential` and `es-module`; seed their ledgers and guards.
4. Only then make `make sweep` non-advisory, and re-seed `guard.txt` on the CI platform.
