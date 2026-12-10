# First upstream sweep — Node v26.13.1 (2026-11-29)

The first full run of the corpus described in [compat-sweep-plan.md](../plans/compat-sweep-plan.md).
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

## Fixes landed after this run

The sweep's failures split into missing surface and wrong behaviour. These are the behaviour bugs
fixed so far; each is backed by the upstream case that exposed it and by a recorded conformance case
where one did not already exist.

| Bug | Fix | Evidence |
|---|---|---|
| `Buffer(...)` threw "class constructors must be invoked with 'new'" because the export was an ES class | the class keeps its semantics and the export is a `Proxy` whose `apply` trap constructs; the class constructor now implements the legacy rules (number size, `new Buffer(42, 'utf8')` error, ArrayBuffer view, typed-array copy) | `test-buffer-slice`, `test-buffer-new`, `test-buffer-no-negative-allocation`, `test-buffer-zero-fill`, `test-buffer-over-max-length` all fail → pass; `test/conformance/buffer/constructor.js` |
| `Buffer.prototype._needle` was an own method, so reflection saw an API Node does not have | the helper is a module function | `test-buffer-generic-methods` reaches its second assertion |
| `indexOf`/`includes` treated `Infinity` as offset 0 | `+Infinity` clamps to length, `-Infinity`/NaN to 0 | `test-buffer-includes` first offset block |
| `server.listen(callback)` threw `ERR_INVALID_ARG_TYPE` | the function-first form binds port 0 | `test/conformance/net/listen-callback.js`; `test-http-client-response-timeout` gets past the listen call |
| `execFile(cmd, [.., 42])` rejected a non-string argv entry, and a negative close code stayed `-1` | argv entries are stringified; a negative status reports the libuv name (`EPERM`) | `test-child-process-execfile` gets past both assertions (it still needs `execFileSync`) |
| `request.destroy()` set `aborted`, suppressing the socket-close `ECONNRESET` | `destroy()` leaves `aborted` alone and tears down; `_onSocketClose` owns the error | `test-client-request-destroy` fails → pass; `test/conformance/http/21-client-abort` stays green |
| `OutgoingMessage` wrote body bytes synchronously even when no transport was ready, so `writableLength`/`outputSize` were 0 and a bare message threw on `_sendBody` | bytes queue in `outputData` and flush when the transport is ready; `outputSize` mirrors the writable state; `destroy()` follows Node's record-error/emit-close rule | `test-http-outgoing-buffer`, `-settimeout`, `-end-multiple` fail/timeout → pass |
| `setTimeout` armed the socket's idle timer but the timeout never reached the request or response | the socket timeout forwards to the client response and to the server's req/res/server (Node's `socketOnTimeout`); `ClientRequest.setTimeout` re-emits it once | new `test/conformance/http/22-client-response-timeout.js`; `test-http-client-response-timeout/-timeout/-timeout-event/-timeout-agent` now pass |
| Every `end()` callback overwrote the previous one, and a chunk on a second `end()` reported `null` instead of `ERR_STREAM_WRITE_AFTER_END` | callbacks are a list; late writes/ends carry the coded errors; `stream.errored` is exposed | `test-http-outgoing-end-multiple` and `test-stream-writable-end-multiple` pass |
| A throw from a server request handler was swallowed when `__ln_emit_uncaught` returned `false`, so the client hung instead of the process exiting | the listener rethrows when no handler took the error, reaching the default fatal path | `test-http-uncaught-from-request-callback` passes; a throwing handler now exits 1 with the error |
| A client that aborted while the server response was outstanding held the loop ref forever | `net.Server`'s `allowHalfOpen` rides the listen command into each accepted connection; a peer FIN finishes unless the listener opted in. HTTP forces it false, matching Node's dropped post-FIN responses | the abort repro exits 0; `test-http-client-response-timeout`; `test/conformance/http/22-client-response-timeout.js` |


Re-running only the http and stream filters after these fixes moved http from 99 to 110 green and
took its timeouts from 84 to 29 (the hangs became real assertions); stream moved 46 to 47. Two
pass→fail flips were explained rather than fixed: `test-http-max-headers-count-overflow` asserts a
llhttp `HPE_*` code that onde deliberately does not use (D42, now ledgered as a divergence, and it
only "passed" before because handler throws were swallowed), and
`test-http-expect-continue-reuse-race` is a pre-existing race that fails about 1 run in 10 on both
the old and the new binary (ledgered as flaky).

The full parallel sweep ran again with the fixed binary and the 18-entry ledger: **651 green**
(26.9% of 2,419 runnable), 1,653 fail, 115 timeout (was 146), 0 harness. Twenty-four cases became
green. Of the five pass losses, three are load-only timeouts that pass standalone
(`test-async-wrap-promise-after-enabled`, `test-child-process-fork-exec-path`,
`test-string-decoder-utf8-large`), one asserts the D42 llhttp code, and one (`test-repl-close`) is
now correctly excluded by the repl ledger glob.

`guard.txt` now lists the passing buffer and HTTP cases and excludes the two explained flips: 639
cases.

Still open as bugs (not missing surface, not yet fixed): the async-hooks `init` resource for timers
is `undefined` instead of the Immediate/Timeout object, with the await trigger chain off by one
(`2 !== 4` in `test-async-hooks-async-await`); `OutgoingMessage.writableLength` counts raw bytes
where Node counts the chunked/serialized bytes, so `test-http-outgoing-properties` still fails its
`len + 8` assertion (it now fails fast instead of hanging); and a write already in flight when
`destroy(err)` is called has already received its callback, so
`test-http-outgoing-destroyed`'s later block still expects Node's asynchronous write timing.

## API additions (second wave)

The 407-case `TypeError: not a function` tail was mostly APIs that sit on machinery onde already
had, plus one class of bug: Node's constructors are callable legacy functions where onde's were ES
classes. Added, with the sweep evidence:

| Surface | Built on | Evidence |
|---|---|---|
| `timers/promises` (`setTimeout`/`setImmediate`/`setInterval`/`scheduler`) and the `timers` module (`timers.promises` is the same object) | the existing timer globals and their handles | new 54-assertion test runs under node and onde; `test-timers-promises` passes; `test-timers-promises-scheduler` and `test-timers-api-refs` flip green |
| zlib stream factories and classes (`createGzip`/`createGunzip`/`createDeflate`/`createInflate`/`createDeflateRaw`/`createInflateRaw`/`createUnzip`, plus `Gzip`…) | the one-shot codec and `stream.Transform`; compression emits one complete member per flush/end | 18 zlib cases flip, 0 regressions; `zlib.test.js` 134 checks |
| `net.BlockList` and `net.SocketAddress`, callable `Socket`/`Server`/`net.Stream`, the server `blockList` option | existing net handles and address parsing | 201 differential checks byte-identical to Node; `test-net-negative-zero` and `test-net-server-blocklist` flip; net conformance 31/31 |
| legacy stream constructors (`Stream.call(this)`, `Readable`/`Writable`/`Duplex`/`Transform`/`PassThrough.call(this)`), `Stream.prototype.pipe`, `duplexPair`, callable `fs.ReadStream`/`WriteStream` | extracted per-instance init over the existing classes | 7 stream cases and 4 `fs-stream-construct-compat` cases flip, 0 regressions |
| callable `http.Server`/`http.Agent`/`net.Server`/`fs.Stats` (with DEP0180), writable `Stats` dates, `fs.Stats` legacy argument form | construct-only Proxies; existing constructors | the `class constructors must be invoked with 'new'` signature drops from 52 cases to 0; 17 of those cases now pass outright |
| `process.getActiveResourcesInfo()` | the isolate's timer tables (`Timeout`, `Immediate`) | four upstream lifetime cases pass; handles/requests are documented as D86 with a conformance case |
| `node:test`'s `suite` (Node's alias of `describe`) | the existing `describe` implementation | `suite`-first upstream files no longer die while loading; `test/node-test/suite.test.js` pins the alias under both runners |
| `Buffer.copyBytesFrom`, `Buffer.stringLength`, the module-level `isAscii`/`isUtf8`/`isLatin1` and an ICU-free `transcode` (D28), plus `readUInt*`/`readInt*`/`writeUInt*`/`writeInt*` for 1–6 bytes and the `Uint`/`BigUint64` aliases | the existing `Uint8Array` subclass, `internal/bytes.js` codecs and untruncated `internal/errors.js` shapes | eight buffer cases flip with no regressions (`test-buffer-isascii`, `-islatin1`, `-isutf8`, `-read`, `-readint`, `-readuint`, `-writeint`, `-writeuint`) and joined `guard.txt`; `buffer.oracle.js` gained a differential section for the whole block. `test-buffer-stringlength` stays red only because the case constructs a `Blob`, and `test-buffer-from` (where `copyBytesFrom` is asserted) needs `vm` |

The third full sweep, with the 218-entry ledger: **713 green** (29.5% of 2,417 runnable), 1,602
fail, 102 timeout, 0 harness. That is +64 gains against the second run; the two pass losses are one
load-only timeout that passes standalone and `test-worker-cleanexit-with-js`, whose workers require
`v8`/`vm` and is now ledgered as unsupported. The `guard.txt` list is 638 cases.

## Fourth sweep — all three suites on release (2026-12-08)

After the remaining buffer sweep APIs (`a48c143`), `node:stream/web` (`a265fd9`),
`diagnostics_channel` (`9aa2da1`), and `class X extends require("stream")` (`0f5c0b1`) landed, the
stale `diagnostics_channel` `unsupported` entries were removed from `status/parallel.json` and the
sweep ran across all three suites (`parallel`, `sequential`, `es-module`) against
`target/release/onde`:

```sh
node test/upstream/run.mjs --advisory --suite all --jobs 8 --timeout 20000 \
     --onde target/release/onde --report-dir target/sweep/full-4
```

| suite        | selected | green | skip (flag / test / ledger) |  fail | timeout | pass rate (runnable) |
| ------------ | -------: | ----: | --------------------------: | ----: | ------: | -------------------: |
| `parallel`   |    5,035 |   750 |                       2,567 | 1,618 |     100 |                30.4% |
| `sequential` |      127 |    12 |                          62 |    48 |       5 |                18.5% |
| `es-module`  |      248 |    29 |                          66 |   152 |       1 |                15.9% |
| **Total**    | **5,410**| **791**|                   **2,695** |**1,818**|**106**|            **29.1%** |

Zero harness errors. Unblocking `diagnostics_channel` added **15 green** cases immediately
(classic pub/sub and `tracingChannel` sync/promise/callback paths). Because `diagnostics_channel`
is backed by the vendored `dc-browser` 1.0.4 polyfill rather than Node 26's native implementation
(D94), Node 26's newer `BoundedChannel`/`boundedChannel` and `Channel#withStoreScope` features are
absent — those 9 cases are now ledgered as `divergence` (`D94`) in `status/parallel.json`, while
builtin instrumentation hooks (`http`, `net`, `child_process`, `worker_threads`, `module`) remain
uninstrumented. `webstreams` also contributed 2 new passes (`test-webstreams-queue-wraparound.js`,
`test-webstreams-writer-closed-abort-pending.js`).

### Release-mode HTTP bugs found and fixed

Switching from `target/debug/onde` to `target/release/onde` exposed two real HTTP bugs that debug
mode's 2× `common.platformTimeout` scaling had masked in earlier runs:

| Bug | Fix | Evidence |
|---|---|---|
| `http.Server#close()` left idle keep-alive sockets open until the client agent's own 1 s idle timer fired (~1.25 s total), beating debug's 2 s timeout (`platformTimeout(1000)`) but failing release's 1 s timeout | `Server#close()` now calls `closeIdleConnections()` (matching Node 19+'s `httpServerPreClose`) and ends in-flight keep-alive responses with `Connection: close` / `httpEnd(false)`. `closeIdleConnections()` tracks pending handle writes via `drain` so same-turn `res.end(body); server.close()` flushes the complete response body before destroying the socket | `test-http-client-close-with-default-agent` (fail → pass in 64 ms), `test-http-default-encoding`, `test-http-server-close-idle-wait-response`, `test-http-server-close-idle-connections-pre-request`; `test/js/lib/http.test.js` §12 |
| `http.Server` had no `keepAliveTimeoutBuffer`, tearing down idle keep-alive sockets right at `keepAliveTimeout`. Debug stretched `platformTimeout(2000)` to 4 s (never racing the 2 s `Atomics.wait`); release ran at 2 s and hit `ECONNRESET` | Added validated `server.keepAliveTimeoutBuffer` (default `1000` ms, matching Node) and delayed the server's idle teardown to `keepAliveTimeout + keepAliveTimeoutBuffer` while keeping the advertised `Keep-Alive: timeout=` header at `keepAliveTimeout` | `test-http-keep-alive-timeout-race-condition` (fail → pass), `test-http-keep-alive-timeout-buffer` (pass); `test/js/lib/http.test.js` §12 |

Re-running the `test-http-` filter and `sequential` suite against `target/release/onde` confirmed
all 100 HTTP guard cases pass (`119` HTTP passes, up from `118`) and `sequential` stays at `12`
passes with 0 regressions. Excluding 3 known-flaky cases (`test-http-expect-continue-reuse-race`,
`test-http-response-status-message`, `test-stream2-httpclient-response-end`), **`guard.txt` now
pins 792 green cases** (`751` `parallel`, `12` `sequential`, `29` `es-module`).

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
  domain, repl, v8, snapshot, SEA). That is classification of 1.0 non-goals, not a passing grade
  for them. `diagnostics_channel` is now enabled via the vendored `dc-browser` 1.0.4 polyfill, with
  Node 26's absent `BoundedChannel` and `withStoreScope` surfaces ledgered as `D94` divergences.

## Next

1. Triage and fill `status/sequential.json` (53 failures/timeouts) and `status/es-module.json`
   (153 failures/timeouts), running `--oracle` on uncertain clusters.
2. Finish classifying the remaining `parallel` failure tail into `gap`, `divergence`, `unsupported`,
   and `flaky` until unexplained failures reach 0 (and fix the remaining cheap clusters such as
   `spawnSync`, D50, if scoped for 1.0).
3. Add the nightly/manual Ubuntu sweep job to `.github/workflows/ci.yml` (advisory first) and
   re-seed `guard.txt` on Linux.
4. Flip `make sweep` non-advisory once unexplained failures are 0 and Linux guard checks are green.
