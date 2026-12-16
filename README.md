# onde

A Node-compatible JavaScript runtime: QuickJS as the engine, Rust as the host.

onde runs the code around the work: CLIs, build steps, config, request handlers with light logic,
the plugin layer inside another tool. It speaks Node's module system (`require`, `import`,
`node_modules`, `exports` maps), its core modules (`fs`, `stream`, `net`, `http`, `https`, `tls`,
`dns`, `zlib`, `sqlite`, `child_process`, `worker_threads`) and its globals, and installs as a
7.8 MB binary (3.7 MB with every optional module compiled out).

Status: M0–M8, M10 (`onde:ffi`), REPL, `tuckbox` plugins, `ondec bundle`, and `@onde/gui-iup`
(50 native widgets including 2D `canvas` & CSS-styled `surface`) are implemented; M9 (1.0
compatibility sweep, packaging, and publish) and the remaining M11 Web Platform APIs are tracked in
[docs/roadmap.md](docs/roadmap.md) and [docs/plans/m11-plan.md](docs/plans/m11-plan.md)
([ADR-0013](docs/adr/0013-web-platform.md)).

Contents: [Quick start](#quick-start) · [Permissions](#permissions-opt-in) · [Building](#building) ·
[What's in the box](#whats-in-the-box) · [Footprint](#footprint) ·
[Performance](#performance) · [One executable](#one-small-executable) ·
[Milestones](#milestones) · [Compatibility](#compatibility) · [Tuckbox](#tuckbox) ·
[Why](#why) · [Credits](#credits) · [Licensing](#licensing) · [Docs](#where-to-read-next)

## Quick start

```sh
cargo build
./target/debug/onde -e '1+1'                 # 2
./target/debug/onde hello.js                 # CommonJS entry
./target/debug/onde main.mjs                 # ES module (TLA, import.meta)
./target/debug/onde --check main.mjs         # parse without running
```

```js
// hello.js
const path = require("path");
console.log(path.join("a", "b"));
process.nextTick(() => console.log("tick"));
Promise.resolve().then(() => console.log("then"));
setTimeout(() => console.log("timer"), 0);
```

`cargo build` builds the workspace; the examples above use the debug `onde` binary. The core
modules are ordinary `require`/`import` targets:

```js
const { Database } = require("node:sqlite");
const db = new Database(":memory:");
db.exec("CREATE TABLE t(v)");
db.prepare("INSERT INTO t VALUES (?)").run("hello");
console.log(db.prepare("SELECT v FROM t").get()); // [Object: null prototype] { v: 'hello' }
```

## Permissions (opt-in)

By default `onde` runs a script with the same authority as the user who started it, exactly like
`node`. When the code is not fully trusted — a plugin, a downloaded build script, an extension
inside another tool — `--permission` confines it to the files, hosts, programs and variables you
name. `--permission` on its own denies everything; each grant opens one door.

```sh
# ad-hoc grants on the command line
onde --permission \
     --allow-fs-read=./data \
     --allow-fs-write=./cache \
     --allow-net-connect=api.example.com:443 \
     --allow-env=PORT \
     plugin.js

# or a reviewed policy file
onde --permission --permission-file=./permissions.json plugin.js
```

A policy file is JSON with comments, and relative paths resolve against the file's directory:

```jsonc
{
  // plugin.js may read this project's data and its cache
  "fs": {
    "read":  ["./data", "/usr/share/zoneinfo"],
    "write": ["./cache"]
  },
  "net": {
    "connect": ["api.example.com:443"],
    "listen":  [":8080"],
    "resolve": ["api.example.com"]
  },
  "child_process": { "spawn": ["git"] },
  "worker": { "spawn": true },
  "env": { "read": ["PORT"] }
}
```

The file and the `--allow-*` flags are mutually exclusive: a reviewed policy cannot be widened by a
wrapper appending an argument. A policy file must be a regular file, no larger than 1 MiB, and not
group- or world-writable; onde refuses to start rather than fall back to allow-all. The nine capabilities are `fs.read`, `fs.write`, `net.connect`,
`net.listen`, `net.resolve`, `child.spawn`, `worker.spawn`, `env.read` and `ffi.load` (native-code
loading, including SQLite extensions and `onde:ffi`'s `dlopen`).

A denied call throws an ordinary `Error` with `code: "ERR_ACCESS_DENIED"`, naming the capability,
the resource and the rule that denied it:

```text
Error: fs.read is denied for '/etc/passwd' by ./permissions.json:4
```

Scripts that want to adapt can ask before trying:

```js
if (process.permission.has("fs.read", "/data/report.csv")) {
  // read it
}
```

### What it covers, and what it does not

Covered: `fs` and JSON/data-module reads; TCP and Unix sockets and DNS; child processes and
`process.kill`; worker threads; `process.env`; SQLite databases, SQLite extensions and `onde:ffi`.

Not covered:

- Once `child.spawn` is granted, the child process is not confined. That grant is arbitrary
  execution; granting a shell or `exec` is the same authority.
- Compiled single-file apps (`ondec`) cannot take a runtime policy yet.
- This is not an OS sandbox. A symlink or a directory rename can still race a path check, so for
  hostile code run it in a container or VM as well.
- Worker threads inherit the policy and cannot widen it; nothing else inherits it.

The user guide is in [docs/guides/permissions.md](docs/guides/permissions.md); the full grammar
and limits are in [docs/plans/permissions-plan.md](docs/plans/permissions-plan.md), and the
decision record is [ADR-0011](docs/adr/0011-permissions.md).

## Building

Every optional module is a Cargo feature, and all of them are on by default:

| feature | module(s) it compiles in | what it links |
|---|---|---|
| `node-net` | `net`, `http`, `dns` | the socket layer and the `ln-http` HTTP/1.1 codec |
| `node-tls` | `tls`, `https` (implies `node-net`) | rustls over `ring`, with the bundled Mozilla roots |
| `node-crypto` | `crypto` | RustCrypto MD5/SHA-1/SHA-2, HMAC and HKDF |
| `node-sqlite` | `node:sqlite` | the bundled SQLite 3.53.2 amalgamation |
| `ffi` | `onde:ffi` | the system libffi (`-lffi`) through `libloading` |
| `node-zlib` | `zlib` | zlib |
| `repl` | interactive REPL (`onde`, `onde -i`) | `ln-repl` (zero new deps; `libc::termios` on Unix) |
| `zstd` | `onde:zstd` | `zstd` 0.13 (C `libzstd` compressor and decompressor) |

`zlib-payload` and `zstd-payload` are not modules: they carry the payload decoders a compiled app
needs for `--compress zlib` and `--compress zstd`.

`make build` and `make release` wrap the first two; `make test`, `make lint` and `make check`
cover the checks, and `make sdk` builds the host SDK.

```sh
cargo build                                                         # every module
cargo build --release
cargo build -p ln-cli --no-default-features                         # none of them
cargo build -p ln-cli --no-default-features --features node-net     # sockets, no TLS
cargo build -p ln-cli --no-default-features --features node-tls     # tls implies net
cargo test --all
```

In `onde`, `node-zlib` is the only zlib consumer, so leaving the feature out drops zlib from that
binary. The SDK is different: `ln-embed` enables `zlib-payload` by default so compiled apps can inflate
`--compress zlib` payloads, and `node-zlib` there only adds the module (about 40 KB; zlib is
already present). An SDK archive built without `zlib-payload` refuses a zlib-compressed app with
a message instead of misreading it. A module the build left out fails with its feature named, on
`require` and `import`, instead of a generic unknown-module error:

> node:sqlite is not available: the `node-sqlite` feature is not enabled in this build. Rebuild
> without `--no-default-features` (or with `--features node-sqlite`) to include it.

`./test/features/run.sh` builds the matrix (default, none, each flag alone, and `node-tls` without
`node-net` to prove the implication) and asserts every message. `./test/features/size.sh` prints
the release cost of each flag; the numbers are in [Footprint](#footprint).

## What's in the box

| Layer | What's there |
|---|---|
| runtime | `console`, `process`, timers and `timers/promises`, `queueMicrotask`, Node-style uncaught errors |
| modules | CommonJS and native ESM, `node_modules` walking, `exports`/`imports` maps, ESM to CJS interop |
| M2 stdlib | `path`, `url`, `util`, `events`, `assert`, `buffer`, `string_decoder`, `os`, `console`, `querystring`, `punycode`, `module`, `constants` |
| M3 I/O | `fs`, `fs/promises`, `stream`, `stream/promises`, `crypto`, `perf_hooks`, `tty`, real stdio |
| M4 network | `net`, `http`, `https`, `tls`, `dns`, `zlib` |
| M5 processes and threads | `child_process`, `worker_threads` with `SharedArrayBuffer`/`Atomics`, `readline`, signals |
| M6 async context | `async_hooks`, `AsyncLocalStorage`, `AsyncResource`, `--async-stack-traces` |
| M7 diagnostics | bootstrap snapshot, `--trace-events`/`--timing`/`--trace-gc`, `--max-old-space-size`, `node:test` |
| storage (after M7) | `sqlite`/`node:sqlite`: bundled SQLite 3.53.2, `Database`, `Statement`, `Session`/changesets, `SQLTagStore`, user-defined functions/aggregates, authorizer, virtual tables, extensions, `backup`, limits, serialize/deserialize |
| native interop (M10) | `onde:ffi`: `dlopen` + libffi, declared or inferred calls, structs, callbacks, JSON envelopes; gated by `ffi.load` |
| next (1.0) | compatibility sweep and packaging (M9) |
| in progress (1.1, M11) | Web Streams core landed: `node:stream/web` + five lazy globals from the pinned MIT `web-streams-polyfill`; next are text/compression streams, `fetch`, `WebSocket`, `Blob`/`File`/`FormData` — [m11-plan.md](docs/plans/m11-plan.md) |

Per-module detail and every deliberate divergence are in [docs/reference/compat.md](docs/reference/compat.md). The
full inventory, repo layout and every harness are in [docs/internals/internals.md](docs/internals/internals.md).

## Footprint

Measured on one machine (M3 MacBook Air, macOS arm64), release build. The install sizes were
measured on 2026-12-10 from the extracted official macOS arm64 tarballs: Node 26.14.0 and Bun
1.3.10. The other rows are from the 2026-11-24 run with Node 26.12.1 and Bun 1.3.10; the onde
column was re-measured after M7 and again after `node:sqlite` landed, on the same machine with
`lowpowermode` off and a load average near 5, which is why the three runtimes reproduce their
earlier figures while onde's moved. Cold start is medians of three; compute is medians of five
repetitions per workload. Harnesses: `test/net/bench.sh`, `test/net/coldstart.js` and
`test/bench/run.js`. Peak RSS is the one figure not re-measured: the machine's sampler falls back
to `footprint`, whose 1 MB granularity cannot resolve the change.

| metric | onde | Node 26 | Bun 1.3 |
|---|---:|---:|---:|
| install size, full features (default) | 7.8 MB | 223 MB | 59 MB |
| install size, no optional features | 3.7 MB | — | — |
| cold start, `-e '1+1'` | 11.6 ms | 92.9 ms | 8.0 ms |
| cold start, `require("http")` | 18.4 ms | 94.2 ms | 15.5 ms |
| peak RSS, hello HTTP server | 9.3 MB | 44.2 MB | 33.2 MB |
| 100 processes, same server (derived) | 927 MB | 4.42 GB | 3.32 GB |
| embedded JS stdlib | 617 KB from 984 KB source (575 KB of minified module source + a 42 KB compiled bootstrap) | — | — |

At 9.3 MB resident, a hundred onde processes cost less than the tool around them; the same hundred
Node processes need 4.42 GB. Startup is not the win: Bun opens in 8.0 ms against onde's 11.6, and
QuickJS has an engine to initialize either way.

### Feature flags and what they cost

The baseline is the minimal release build, `--no-default-features` at 3.7 MB; the full build is
7.8 MB. Each figure is what that flag adds on top of the baseline.

| feature | modules it brings back | footprint | what it links |
|---|---|---:|---|
| baseline | core only (`fs`, `stream`, `buffer`, `console`, `path`, `os` …) | 3.7 MB | QuickJS, the runtime core, tokio (fs pool, child_process IPC, signals) |
| `repl` | interactive REPL (`onde`, `onde -i`) | +48 KB | `ln-repl` (zero new deps; `libc::termios` on Unix) |
| `node-zlib` | `zlib` | +106 KB | zlib |
| `node-crypto` | `crypto` | +127 KB | `ln-crypto`: SHA-1, SHA-2, MD5, HMAC, HKDF |
| `ffi` | `onde:ffi` | +170 KB | the system libffi (`-lffi`) |
| `node-net` | `net`, `http`, `dns` | +220 KB | the socket layer and the `ln-http` HTTP/1.1 codec |
| `zstd` | `onde:zstd` | +536 KB | `zstd` 0.13 (C `libzstd` compressor and decompressor) |
| `node-tls` | `tls`, `https` | +1.4 MB | rustls, tokio-rustls, `ring`, `webpki-roots`, `rustls-pemfile` |
| `node-sqlite` | `node:sqlite` | +2.1 MB | the bundled SQLite 3.53.2 amalgamation |

Each cost is measured as a step on the ladder rather than by subtracting from the full build, so
it is what a size-trimmed build actually pays when the module comes back. Measured on the same machine and system as the table above (M3 MacBook Air,
macOS arm64), on 2026-11-25, release profile with thin LTO. The byte-level figures move with the
toolchain and the linker; the deltas are the part worth comparing, and
`./test/features/size.sh` re-measures them on the machine it runs on.

`node-tls` is where the weight is, and `https` is its only other consumer in the stdlib. `ffi` was
measured on 2026-11-27 the same way: 7,957,984 bytes with it and 7,784,352 without, on an otherwise
identical feature set: +173,632 bytes (≈ +170 KB, 2.2%). It links the system libffi (`-lffi`), so
the figure moves with the platform package rather than with our code. `repl` was measured on
2026-12-08 the same way (release profile with thin LTO, macOS arm64): 7,473,488 bytes with it and
7,425,056 without on the full feature set (+48,432 bytes, ≈ +48 KB, 0.65%), and 3,861,712 bytes
with it versus 3,796,192 without on the minimal `--no-default-features` baseline (+65,520 bytes,
≈ +64 KiB, 1.7%). It adds no third-party crates and is omitted from `ln-embed` compiled apps.
`zstd` was measured on 2026-12-09 the same way: 8,009,952 bytes with it and 7,473,584 without on
the full feature set (+536,368 bytes, ≈ +524 KiB, 7.2%), and 4,348,816 bytes with it versus
3,796,192 without on the minimal baseline (+552,624 bytes, ≈ +540 KiB, 14.6%). It pulls in both
the `libzstd` compressor and decompressor (unlike `ln-embed`'s `zstd-payload`, which links only the
decompressor).

`node-net` does **not** remove tokio, and the table does not claim it does: the fs offload pool,
child-process IPC and signals use tokio whatever the module flags say, so tokio and `mio` stay in
the graph (`socket2` with them, through tokio's `net` feature). What `node-net` removes is the
module code and our direct `socket2` dependency; the measured delta is the honest number for that.

In a compiled-app archive, `zlib-payload` is already on, so `node-zlib` adds only the module,
about 40 KB. `cargo tree -i ln-zlib` shows which build carries the library.

## Performance

### HTTP

| metric | onde | Node 26 | Bun 1.3 |
|---|---:|---:|---:|
| HTTP throughput, 100 keep-alive connections | 13.2k req/s | 30.0k req/s | 29.5k req/s |
| HTTP p50 | 0.45 ms | 3.19 ms | 3.20 ms |
| HTTP p99 | 45.7 ms | 6.8 ms | 6.4 ms |
| share of Node's requests/s | 44% | 100% | 98% |

The p50 is lower than Node's because onde's requests are cheap; the tail is much worse because
every connection queues behind one isolate thread. That is the single-isolate ceiling, not the
async-hooks plumbing (which costs nothing for a server that never loads `async_hooks`). M7 took the
p99 from 52.5 ms to 45.7 ms and throughput from 12.9k to 13.2k req/s, which is allocation work, not
an architecture change. A second isolate is a 1.1 item.

### Pure JavaScript

| workload | Node 26 | onde | ratio |
|---|---:|---:|---:|
| string building | 22.5 ms | 43.0 ms | 1.9x |
| sort 200k | 30.2 ms | 91.2 ms | 3.0x |
| JSON 5×100k | 171.0 ms | 779.0 ms | 4.6x |
| fib(30) | 6.0 ms | 55.8 ms | 9.3x |
| object churn 300k | 2.7 ms | 49.9 ms | 18.5x |

Median 4.6x. QuickJS has no JIT and no generational nursery, so allocation-heavy code pays the
most. For a CLI, a build step or a request handler with light logic that is decent; for a bundler,
a minifier or a 10 MB JSON transform it is the wrong runtime.

### Startup

A large CommonJS entry is parsed before any of it runs, and that parse is most of a CLI's startup.
`ONDE_COMPILE_CACHE=<dir>` keeps the resulting QuickJS bytecode and reuses it on the next run: the
source is hashed (xxh3-128) and parsed only on a miss. Entries are keyed by the file's path and
content and by the engine build, so a different onde binary simply misses; writes are serialized
with an advisory lock, so several onde processes can share one directory. The directory is
executable content, so it must be one this user owns with no group or world access — otherwise the
cache is ignored.

Measured on the 2.5 MB Diogenes bundle, `onde cli.cjs --help` takes about 470 ms cold and 197 ms
warm (10.1 MiB of bytecode, 4.2x the source). Files under 4 KiB are not worth an entry, and a
compiled app does not need any of this: `ondec` turns the parse into a build step.

## One small executable

`ondec` packages an app as a single program: it bundles the sources with rolldown, compiles every
module to QuickJS bytecode, and links the payload against a static runtime library. The result needs
neither `onde` nor Node, `node_modules`, the sources or the SDK at run time.

```sh
# In the onde checkout: the tool, and the SDK for this machine.
cargo build --release -p ondec
./scripts/build-sdk.sh                        # onde.h + libonde-<tuple>.a, prints the path
export ONDE_SDK=$(ls -d dist/sdk/*/* | tail -1)           # dist/sdk/0.1.0/<tuple>

# Anywhere: bundle a project into one executable.
target/release/ondec build ~/app/src/main.js --sdk "$ONDE_SDK" -o ~/app/app
```

`cargo install --path crates/ondec` puts the tool on `PATH` if you would rather not type the
checkout's path.

> **Alpha.** Fetching the SDK is a release-stage feature: once the first alpha publishes `onde.h`
> and the `libonde-<tuple>.a` cells as GitHub release assets, `ondec build` downloads and verifies
> them by itself and `--sdk` becomes optional. There are no release assets yet, so `--sdk` is
> required and the SDK is built locally with the script above.

Sizes and startup, measured 2026-11-23 on the same machine as [Footprint](#footprint) (macOS
arm64, release build):

| app | executable | cold start |
|---|---|---|
| hello world (210 B payload) | 4.8 MB | 18 ms |
| [vibe-cpc](https://github.com/Anson2251/vibe-cpc) (1.1 MiB payload) | 6.0 MB | 25 ms (Node: 105 ms) |
| 34,000-function module (4.3 MiB payload) | 9.4 MB | 26 ms |
| the same, `--compress zstd:19` (543 KiB payload) | 5.4 MB | 29 ms |

A compiled app never parses its sources: a 1.9 MiB module loads from bytecode in about 5 ms where
`onde` needs about 790 ms to parse it. A hello-world app is also smaller than the interpreter that
produced it — 6.9 MB against `onde`'s 7.8 MB — because only the runtime code the app reaches is
linked in.

The size table was measured before `node:sqlite` landed. The default SDK now carries the bundled
SQLite as well: a hello world links at 6.6 MiB (6.9 MB) instead of 4.8 MB, and every row grows by
the same archive code. An archive built with
`cargo build --release -p ln-embed --no-default-features` leaves SQLite out and links the same
hello world at 4.4 MiB (4.6 MB); payload and startup figures are unaffected either way.

Compression buys size, not speed. `--compress` takes `none` (the default), `zlib`, or
`zstd[:level]`: zlib costs nothing because the runtime already links it for the payload format,
while zstd compresses better and decodes faster but adds a 249 KB decoder to every image.

Cross-building is explicit: `--target <tuple>` names the cell, and `--cc` or `CC_<tuple>` names the
compiler (`gcc`, `clang`, `zig cc`, `cl`) — a non-host target is never compiled with the host's
`cc` by default. `--print-command` prints the link line instead of running it, and `--packager
wrappe` stages the same bundle for a self-extracting binary when there is no C toolchain at all.
The payload format, the cell matrix and the parts still open are in
[docs/plans/standalone-build-plan.md](docs/plans/standalone-build-plan.md).

## Milestones

- The engine is vendored quickjs-ng 0.17.0 plus a ~260-line job-queue patch. The host owns the
  microtask queue, so `async_hooks`/`AsyncLocalStorage` propagate across `await`, `then`, ticks,
  microtasks, timers, `fs` callbacks and async function bodies
  ([docs/plans/m6-plan.md](docs/plans/m6-plan.md), [ADR-0009](docs/adr/0009-async-context.md)).
- M7 added the build-time bootstrap snapshot, `--trace-events`/`--timing`/`--trace-gc`,
  `--max-old-space-size` and a `node:test` runner, and stopped an idle socket from holding 64 KiB
  of read buffer. [docs/plans/m7-plan.md](docs/plans/m7-plan.md) is the record.
- `node:sqlite` landed after M7 as a standalone work package: the synchronous surface plus
  user-defined functions and aggregates, the authorizer, sessions and changesets, JavaScript-backed
  virtual tables and extension loading, over a bundled SQLite 3.53.2. The one Node surface left out
  is `diagnostics_channel`'s `'sqlite.db.query'` events.
  [docs/plans/sqlite-plan.md](docs/plans/sqlite-plan.md) has the contract and the gap.
- M8 added an opt-in sandbox for code you do not fully trust, off unless `--permission` is asked
  for. See [Permissions](#permissions-opt-in).
- M10 added `onde:ffi` before 1.0: a `dlopen`/libffi extension with declared or inferred calls,
  decoded structs, same-thread callbacks and JSON envelopes. It is gated by M8's `ffi.load` and
  compiled in by the `ffi` feature. The optional-declaration calling model is inspired by aardio's
  `raw` library ([Credits](#credits)). Types are explicit because the ABI is target-specific:
  struct passing, alignment and register assignment differ by target, and `long`/`size_t` change
  width off LP64. [docs/plans/ffi-plan.md](docs/plans/ffi-plan.md) is the record;
  [docs/guides/ffi.md](docs/guides/ffi.md) is the usage guide.
- One measured gap is recorded rather than closed: HTTP throughput is 0.45x of Node in a single
  isolate. The tail and the single-isolate ceiling are 1.1 work; see [Performance](#performance)
  and [docs/plans/m4-plan.md](docs/plans/m4-plan.md) §8.

### Roadmap

| Milestone | Adds |
|---|---|
| M0–M2, done | engine binding, scheduler and timers, CommonJS and ESM, `process`, stdlib tier 0 |
| M3, done | `fs`, streams, `crypto`, `perf_hooks`, real stdio |
| M4, done | `net`, `http`/`https`, `tls`, `dns`, `zlib` |
| M5, done | `child_process`, `worker_threads` with shared memory and `Atomics`, `readline`, signals |
| M6, done | `async_hooks`/`AsyncLocalStorage` on a host-owned job queue; the engine is vendored |
| M7, done | bootstrap snapshot, diagnostics flags, heap limits, `node:test`, the idle-socket fix |
| M8, done | opt-in sandbox ([Permissions](#permissions-opt-in)) |
| M10, done | native interop: `onde:ffi` (`dlopen` + libffi, structs, callbacks) |
| M9 | compatibility sweep, packaging, publish (1.0) |

Exit criteria and sequencing for every milestone are in [docs/roadmap.md](docs/roadmap.md).

## Compatibility

onde is Node-compatible, not byte-identical. Native addons (N-API), `vm`, `cluster`, `inspector`,
HTTP/2, `dgram` and full `Intl` are absent, and each isolate runs on one thread with deterministic
scheduling and an explicit microtask model. The per-module matrix and every deliberate divergence
are in [docs/reference/compat.md](docs/reference/compat.md).

## Tuckbox

`tuckbox/` is a small npm: TypeScript, compiled to CommonJS, and run by onde. Every module it uses
is one onde implements, so it exercises the runtime the way a real tool would.

```sh
cd tuckbox && pnpm install && pnpm build
onde=$PWD/../target/debug/onde
tuckbox=$PWD/bin/tuckbox.js

mkdir /tmp/app && cd /tmp/app
printf '{"name":"app","dependencies":{"debug":"^4.3.0"}}' > package.json
"$onde" "$tuckbox" install
"$onde" "$tuckbox" ls
```

`install`, `ci`, `add`, `remove` and `ls`. Tarballs are checked against `dist.integrity`, unpacked
once into a content-addressed store, and hardlinked into `node_modules`. A package is nested only
where two versions genuinely conflict, so the tree resolves the same way under node and onde. The
install numbers come from `/usr/bin/time -l` on an empty cache in a fresh directory, for the same
two packages (`debug`, `ms`), against `npm install --no-audit --no-fund` (npm 11.20.0):

| | tuckbox on onde | `npm install` |
|---|---|---|
| wall time | 0.23 s | 0.44 s |
| peak RSS | 21 MB | 107 MB |
| rebuild from the store | 0.03 s, 10 MB | |

`pnpm test` in `tuckbox/` runs every suite under node and under onde and compares the output;
`TUCKBOX_NET=1 pnpm test` adds the suite that installs real packages from the registry. It skips
lifecycle scripts, `.bin` links, peer and native dependencies, and the full scope is in
[docs/guides/tuckbox.md](docs/guides/tuckbox.md).

The real npm gets further than a demo usually does: `onde "$(command -v npm)" --help` prints npm
11.20's help with no version warning. A command that walks the tree, `npm ls`, now gets past
`node:diagnostics_channel` (landed 2026-12-01) and stops in minipass on
`class Minipass extends require('stream')`: Node's `require('stream')` is the legacy `Stream`
constructor, onde's is an object of classes. That is the honest line: the CLI loads and runs, and
the next gap is the stream module's export shape.

## Why

Node's cost comes from V8's memory floor, an install-time dependency graph, and libuv's surface.
For CLIs, edge handlers, build scripts and embedded scripting, what matters is Node's semantics
(module system, `process`, timers, streams, `fs`) and its API shape. The engine underneath is the
part you can replace.

QuickJS gives a 1 MB engine with ES2023-level language support and fast startup, but no runtime
around it. There is no event loop, no timers, no module loading from disk, no `process`, and the
microtask queue has to be re-hosted carefully. Those are what this repository builds.

## Where to read next

Start at [docs/README.md](docs/README.md) for the full 1.0 documentation index, or jump straight to:

1. [docs/guides/gui.md](docs/guides/gui.md) and [docs/reference/gui/README.md](docs/reference/gui/README.md) for the native GUI tutorial, per-category reference for all 50 widgets (`@onde/gui-iup`), [Todo demo](examples/gui-todo/README.md), [7-tab Widget Gallery](examples/gui-gallery/README.md), and [Doc Reader](examples/doc-reader/README.md) (remark Markdown rendered through LiteHTML).
2. [docs/guides/ffi.md](docs/guides/ffi.md) and [docs/reference/onde/README.md](docs/reference/onde/README.md) for `onde:ffi` and the `onde:` extension modules (`onde:ffi`, `onde:loop`, `onde:lz4`, `onde:plugin`, `onde:zstd`).
3. [docs/guides/permissions.md](docs/guides/permissions.md), [docs/guides/standalone-build.md](docs/guides/standalone-build.md), and [docs/guides/tuckbox.md](docs/guides/tuckbox.md) for `--permission`, `ondec` single-file/app bundles, and `tuckbox`.
4. [docs/spec/README.md](docs/spec/README.md) for the normative 1.0 technical specifications (runtime core, standalone builds, permissions, FFI, plugins, SQLite, REPL, GUI plugin, canvas & `surface`).
5. [docs/reference/compat.md](docs/reference/compat.md) for the Node.js API matrix and deliberate divergences.
6. [docs/internals/architecture.md](docs/internals/architecture.md), [docs/internals/internals.md](docs/internals/internals.md), and [docs/roadmap.md](docs/roadmap.md) for runtime internals, harnesses, and milestones.

The decisions behind the structure (scheduler, event loop, module system, handles, HTTP codec, plugins, GUI) are in [docs/adr/](docs/adr/), and [docs/internals/internals.md](docs/internals/internals.md) §5 gives the reading order.

## Credits

`onde:ffi` is inspired by [aardio](https://aardio.com/)'s FFI design, in particular the calling model of its `raw` library:
load a module, then call an exported symbol with or without a prototype and let the values carry
their C types. aardio calls this the declaration-free route and recommends it unless a specific
data type requires a declaration. onde keeps that shape and adds typed boxers and an explicit
refusal when a value's C type is ambiguous. The aardio documentation is the reference for
[direct calls](https://aardio.com/zh-cn/docs/library-guide/builtin/raw/directCall.html) and for
[`raw.loadDll` and `dll.api`](https://aardio.com/zh-cn/docs/library-guide/builtin/raw/api.html).

### Third-party code

The Rust graph is crates.io only, and `deny.toml` checks it. What sits
outside it:

- **quickjs-ng 0.17.0** (MIT), the engine, vendored as C under `vendor/rquickjs-sys/quickjs` with
  the host job-queue patch in `vendor/job-queue-hook.patch`, and **rquickjs-sys 0.14.0** (MIT), the
  crate around it, resolved from the tree by `[patch.crates-io]` in `Cargo.toml`;
- **`web-streams-polyfill` 4.5.1** and **`dc-browser` 1.0.4** (both MIT), the two builds under
  `js/vendor/`, with their notices in the files and the `LICENSE` beside each;
- **punycode.js 2.1.0** (MIT, Mathias Bynens), the implementation `js/lib/punycode.js` follows
  through Node's copy, and **ansi-regex** (MIT, Sindre Sorhus), the one pattern copied into
  `js/lib/util.js`;
- **libffi** (MIT), the system library `onde:ffi` links with `-lffi`; it is a host package (the
  macOS SDK, or `libffi-dev` on Linux), not vendored.

The Node tree the upstream sweep runs against is test input, downloaded from
`test/upstream/node.lock` (MIT); `tuckbox`'s TypeScript and `@types/node` are dev-only for the same
reason.

Everything else under `js/lib` is hand-written for this project; where a file follows an upstream
implementation, its header says so.

## Licensing

onde is free for commercial use under both of its licenses. The split is by crate, and the rule is
"the bricks are MIT, the machine is MPL-2.0".

**MPL-2.0 — the runtime machine:** `ln-engine`, `ln-runtime`, `ln-io`, `ln-embed`, `ln-repl`,
`ln-cli`, `ondec`. Use it, modify it, sell it, embed it in a product. If you distribute a modified version,
the files you changed stay under MPL-2.0 and their source must be made available. Files you add
are yours to license as you like. Distributing an unmodified build only asks that recipients can
reach the source, which for this repository is a URL.

**MIT — the reusable bricks and the JavaScript surface:** `ln-abi`, `ln-payload`, `ln-crypto`,
`ln-error`, `ln-ffi`, `ln-http`, `ln-sched`, `ln-sqlite`, `ln-zlib`, `ln-modules`, plus everything
under `js/` and the `tuckbox` demo. Take them anywhere, including into closed-source products, as
long as the copyright notice travels with them. The `js/` files are embedded into the binary at
build time, so a shipped `onde` is a mixed work: MPL-2.0 for the Rust crates, MIT for the
JavaScript. The third-party code in the tree and the binaries is listed in [Credits](#credits).

The full texts are [LICENSE](LICENSE) (MPL-2.0, canonical copy from mozilla.org) and
[LICENSE-MIT](LICENSE-MIT).

In practice:

- Embedding onde in a closed-source product is allowed; your own code stays yours.
- Forking onde and shipping a closed-source distribution is not.
- Every third-party dependency that ships in a build is permissive, public domain, or MPL-2.0
  (`deny.toml` covers the Rust graph; the rest is listed in [Credits](#credits)), so the MPL-2.0
  crates combine cleanly with all of them, and downstream projects under MIT, Apache-2.0 or GPL
  can depend on these crates without adopting MPL-2.0 for their own files.

Contributions are accepted under the license of the crate being touched, with a `Signed-off-by`
line (DCO). Copyright stays with each author; this project takes no assignment, and there is no CLA.

The name and logo are covered by neither license.
