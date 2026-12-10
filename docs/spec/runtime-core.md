# Runtime Core Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0001](../adr/0001-engine-baseline.md), [ADR-0002](../adr/0002-microtask-scheduler.md), [ADR-0003](../adr/0003-event-loop.md), [ADR-0004](../adr/0004-module-system.md), [ADR-0005](../adr/0005-ops-protocol.md), [ADR-0006](../adr/0006-handles-and-events.md), [ADR-0007](../adr/0007-http-codec.md), [ADR-0008](../adr/0008-processes-and-threads.md), [ADR-0009](../adr/0009-async-context.md), [ADR-0014](../adr/0014-loop-sources.md), [ADR-0015](../adr/0015-lz4-stdlib-bytecode.md), [Architecture](../internals/architecture.md)

## 1. Scope & Terminology

This specification defines the normative execution model, scheduling invariants, I/O and loop-source protocols, module resolution rules, embedded bytecode formats, async context tracking, concurrency primitives, and CLI contract of the onde core runtime across `ln-engine`, `ln-sched`, `ln-runtime`, `ln-modules`, `ln-io`, `ln-http`, and `ln-cli`.

The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as described in RFC 2119.

| Term | Definition |
| --- | --- |
| **Isolate** | One single-threaded execution unit (`ln_runtime::Isolate`) owning one `Engine`, one `Scheduler`, one `Driver`, one `ModuleRuntime`, and per-isolate bridge state. |
| **Checkpoint** | One complete drain of the `nextTick` and microtask queues (`Scheduler::checkpoint`) followed by rejection event flushing. |
| **Turn** | One unit of macrotask work returned by `Driver::next` (`Timer`, `Completion`, `Immediate`, `BeforeExit`, `Exit`, or `Wait`). |
| **Op** | A bounded, one-shot blocking capability (`ln_io::Op`) executing on the isolate thread (sync) or offload pool (async), settling with one `OpDone`. |
| **Handle** | A long-lived resource (socket, listener, TLS/HTTP connection, child process, worker) emitting ordered events through a parked queue and a single `Completion(id)` wakeup. |
| **Loop Source** | A native event-loop participant registered via `onde:loop` (`Mode::Poll` or `Mode::Block`) integrated into `ChannelReactor::wait`. |

### 1.1 Crate Layering Invariants

- `ln-sched` **MUST NOT** depend on QuickJS or hold JS values; it owns deterministic queue, timer, driver, and loop-source policy.
- `ln-engine` **MUST NOT** implement Node.js semantics; it owns `JSRuntime`/`JSContext`, the host-owned job queue FFI, hooks, SAB allocation, and bytecode compilation.
- `ln-modules` **MUST NOT** depend on QuickJS or perform runtime policy decisions; it owns CJS/ESM resolution, `package.json` maps, `file:` URLs, and CJS export scanning.
- `ln-io` and `ln-http` **MUST NOT** hold `JSValue` handles or call into JavaScript; all cross-thread transfers **MUST** use owned Rust data converted on the isolate thread.

## 2. Isolate Execution Model & Boot Sequence

### 2.1 Thread Pinning & Memory Limits

1. An `Isolate` **MUST** remain pinned to its creating OS thread (`!Send`); no `JSValue` or `JSContext` **MAY** cross thread boundaries.
2. Each `Engine` **MUST** install the process-global `SharedArrayBuffer` allocator (`sab::install`) and enable blocking atomics (`JS_SetCanBlock(rt, true)`) before any JavaScript executes. Each SAB block uses a 16-byte `#[repr(C)]` header carrying an `AtomicU64` refcount so payloads preserve 16-byte alignment.
3. If `Config.inheritable.max_old_space_size` is configured (`--max-old-space-size <MB>`), `Engine::set_memory_limit` **MUST** be applied before bootstrap evaluation. Under an active memory limit, an uncaught `null` exception sentinel **MUST** be rendered as `FATAL ERROR: JavaScript heap out of memory` with exit code `1`.

### 2.2 Isolate Boot & Teardown Sequence

`Isolate::with_channel` **MUST** execute initialization in the following order:

1. Construct `Engine` (`new` or `new_with_cancel`), installing the SAB allocator, `JobQueue` hook (`JS_SetJobQueueHook`), and cooperative interrupt handler (checking `cancelled` and microtask `deadline`).
2. Apply `max_old_space_size` (if set) and create `Scheduler` (with `Budget`), `Driver`, `Sources`, `Bridge`, `ExitState`, `RuntimeState`, and `Permit`.
3. Compute ordered plugin roots (`ln_modules::default_plugin_roots`), construct `ModuleRuntime`, initialize `CompileCache` from `ONDE_COMPILE_CACHE`, validate and attach any compiled-mode payload (`set_payload`, returning `Failure::AbiMismatch` / exit `78` on engine mismatch), and install `EsmResolver`/`EsmLoader`.
4. Create the per-isolate `RequestIdAllocator` (starting at `1`), `OpBridge`, `HandleBridge` (when `node-net` is enabled), `SignalBridge`, `ProcBridge`, `IpcBridge`, `LoopState`, `AsyncTracker`, `Diagnostics` (main isolate only), and `WorkerBridge`.
5. Seed initial permission-tracked descriptors: `0` (`READ`), `1` (`WRITE`), `2` (`WRITE`), and `ONDE_IPC_FD` (`READ_WRITE`, main isolate only).
6. Install `__ln_host` and privileged `__ln_loader` globals (`host::install`), then evaluate `js/bootstrap.js` via `bootstrap::install`. Any bootstrap failure **MUST** abort isolate construction as `Failure::Engine`.
7. Optionally expose global `require` (`config.expose_require`, used by `-e`, REPL, and `eval: true` workers).
8. Install the engine promise rejection tracker (`__ln_track_rejection`) and eager (inert) `async_hooks` engine hooks (`install_engine_hooks`, plus `JS_SetAsyncStackHook` when `--async-stack-traces` is enabled).

On completion or `Drop`, `Isolate::finish` **MUST** run `exit` listeners (unless already failed prior to user code or `--check`), then shut down subsystems **before** `Engine` drops: `sched.shutdown()`, release worker self-ref, clear `sources` (releasing JS closures prior to FFI library unload), `signals`, `procs`, `ipc`, `handles`, `workers`, `sqlite`, `zlib`, `ffi`, discard pending ops and release their external refs, and flush `diagnostics`.

## 3. Deterministic Microtask Scheduler

### 3.1 Host-Owned Job Queue

- `ln-engine` **MUST** intercept every QuickJS engine job via `JS_SetJobQueueHook` into `JobQueue` (`VecDeque<*mut JSJob>`), preserving FIFO enqueue order.
- The engine's internal `rt->job_list` **MUST** remain empty while the hook is installed (`debug_assert!(!runtime.is_job_pending())`).
- Engine jobs **MUST** be executed one at a time solely through `Engine::run_next_job` inside the runtime's `pump_job` scheduler task; each job **MUST** be freed via `JS_JobFree` immediately after `JS_JobRun` or at teardown.

### 3.2 Checkpoint Drain Algorithm

Every entry-point evaluation and every macrotask callback **MUST** be followed by `Isolate::checkpoint_all`, which drains `Bridge` ticks/rejections, seeds a `pump_job` microtask whenever `engine.has_jobs()` and `micros` is empty, and invokes `Scheduler::checkpoint`:

1. **Re-entrancy guard:** A nested `checkpoint()` call **MUST** return `Checkpoint::Nested` immediately without draining or flushing rejections.
2. **Pass A (`ticks`):** Pop and run `process.nextTick` jobs FIFO until `ticks` is empty.
3. **Pass B (`micros`):** Pop and run microtask jobs (`queueMicrotask`, `pump_job` for Promise reactions, host microtasks) FIFO until `micros` is empty. Each `pump_job` reads `next_job_tag()`, brackets `run_next_job()` with `AsyncTracker::enter`/`leave`, drains `Bridge`, and re-arms itself at the tail of `micros` if `engine.has_jobs()`.
4. **Pass C (re-check):** If `ticks` became non-empty during Pass B, repeat from Pass A.
5. **Rejection flush:** When both queues are empty, emit `Event::UnhandledRejection` for every unreported rejection candidate, then emit deferred `Event::RejectionHandled` for previously reported rejections that acquired a handler during the checkpoint. Drain `SinkMailbox` afterwards; `checkpoint_all` loops while pending work or pending rejections remain.

### 3.3 Exceptions, Budgets, and `process.exit`

- A throwing job **MUST** emit `Event::Uncaught` inline; the runtime dispatches `process` `"uncaughtException"` listeners and continues draining if absorbed, or marks `state.fatal = true`, prints a formatted diagnostic, sets exit code `1`, and flips `stop` if unhandled.
- **Budgets:** If `--max-microtasks <N>` (`Budget::max_jobs_per_checkpoint`) is reached before popping a job, `checkpoint` **MUST** stop leaving pending queues intact and emit `Event::BudgetExceeded`. If `--microtask-timeout <MS>` (`Budget::max_wall_per_checkpoint`) expires, both the scheduler check and the engine interrupt deadline abort execution (`BudgetHit::Wall`). Budget trips exit with status `1` and print a diagnostic to stderr.
- **`process.exit(code)`:** Marks the JS sentinel error uncatchable (`JS_SetUncatchableError`), sets `exit.requested = true`, `exit.exit_code = code`, and `stop = true`. The checkpoint **MUST** return `Checkpoint::Stopped` without running remaining microtasks or flushing rejections; `exit` listeners still run synchronously in `finish()`.

## 4. Event Loop & `onde:loop` Sources

### 4.1 Turn Phases & Refcounting

Each turn of `Driver::next(now)` **MUST** follow strict phase ordering:

1. **Timers (snapshot):** If `driver.refs() > 0`, take `TimerQueue::due_snapshot(now)` from the `(deadline, seq, id)` min-heap. Delays and repeat periods **MUST** be clamped to `MIN_TIMEOUT = 1 ms`. Cancellation is lazy, with heap compaction when `heap.len() > timers.len() * 2 + 64`. Late intervals reschedule to `now + period` (no catch-up burst).
2. **Completions:** Drain queued `Turn::Completion(u64)` values delivered by the reactor.
3. **Immediates (snapshot):** Snapshot current `setImmediate` IDs and fire each still-live entry. Immediates scheduled during the check phase belong to the next turn and **MUST** trigger an immediate next-turn iteration without blocking.
4. **Idle / Wait decision:** If `driver.refs() == 0`, emit `Turn::BeforeExit` once per idle period (revivable if listeners schedule ref'd work), then `Turn::Exit`. Otherwise return `Turn::Wait(next_timer_deadline)`.

### 4.2 Completion ID Partitioning

Every completion routed by `Isolate::handle_completion` uses a non-overlapping `u64` namespace:

| Range / Constant | Owner | Dispatch Target |
| --- | --- | --- |
| `1 .. (1 << 40)` | `RequestIdAllocator` (ops, net handles, child processes, workers) | `__ln_op_done`, `__ln_handle_event`, `__ln_proc_event`, `__ln_worker_event`, `__ln_parent_message` |
| `(1 << 40) .. (1 << 41)` | `SOURCE_COMPLETION_BASE..LIMIT` (`onde:loop` sources) | `LoopState::drain_source(id, 32)` |
| `u64::MAX - 1` | `IPC_COMPLETION_ID` (forked child IPC channel) | `__ln_ipc_event` |
| `u64::MAX` | `SIGNAL_COMPLETION_ID` (process signals) | `__ln_signal` |

### 4.3 `ChannelReactor`, `WakerPipe`, and `onde:loop`

`ChannelReactor` pairs an `mpsc` completion channel with a Unix non-blocking `FD_CLOEXEC` self-pipe (`WakerPipe`). Every `CompletionSender::send` pushes to the channel and writes one byte to the pipe; `CompletionSender::wake` writes one byte without a completion.

The `onde:loop` builtin exposes `register(options)` and `wake()`:

```js
// onde:loop.register(options) -> { id, unregister(), ref(), unref(), get refed() }
// options: { fd?: number, drain: (budget: number) => void, wait?: (ms: number, wakerFd: number, signalFd: number) => boolean, ref?: boolean }
```

- **Worker restriction:** Calling `register` from a worker isolate **MUST** throw `ERR_LOOP_NO_REACTOR`.
- **Poll mode (`wait` omitted):** `fd` **MUST** be a non-negative integer (`ERR_LOOP_INVALID_FD` / `ERR_INVALID_ARG_VALUE`). `ChannelReactor::wait` polls `waker.read_fd()` plus all pollable source FDs via `poll(2)` up to `min(timeout, sources.timeout())`.
- **Blocking mode (`wait` provided):** At most **one** blocking source **MAY** be active at a time; a second registration **MUST** fail with `ERR_LOOP_SOURCE_CONFLICT`. `wait(ms, wakerFd, signalFd)` receives `ms = -1` when no deadline applies, `wakerFd` (read end to monitor), and `signalFd` (write end for native self-wakeup). `wait` **MUST NOT** run application callbacks; it queues events and returns `true` if events are pending.
- **Drain phase:** Ready sources enqueue `Completion(source_id)` and run `drain(32)` as a normal `Origin::Completion` macrotask followed by `checkpoint_all()`. Exceptions thrown inside `wait` are parked and re-reported on the subsequent `drain` turn. Mutations (`register`, `unregister`, `setRef`) issued during `drain` are queued in `LoopState::pending` and applied once `drain` returns.

## 5. Ops, Handles, Events & HTTP Codec Protocol

### 5.1 Ops Protocol (`ln-io::Op`)

- **Lazy pool:** `OpBridge` creates its tokio `Pool` (`worker_threads(1)`, `max_blocking_threads(io_threads)`, `enable_io()`, `enable_time()`) on first async op or handle command, never at boot. Pool creation failure settles the op with `ERR_IO_POOL`.
- **Sync vs Async:** Synchronous `fs` calls execute `ln_io::execute` directly on the isolate thread (invariant O6). Async ops (`fs`, `dns.lookup`) hold exactly one external loop ref from `submit` until `take` (O3), carry a cooperative `Arc<AtomicBool>` abort flag, catch panics as `EIO`, and deliver `OpDone::{Ok, Err, Aborted}` via `Completion(id)`.

### 5.2 Handle & Event Protocol (`ln-io::net`, `ln-io::proc`)

- Long-lived resources (`HandleBridge` for TCP/Unix/TLS/HTTP, `ProcBridge` for children, `WorkerBridge` for workers) park plain Rust events in a per-handle `Mutex<HashMap<id, VecDeque<Event>>>` and emit a single `Completion(id)` per event.
- **Refcounting (H3):** Each live handle holds at most one external loop ref (`listen`/`connect`/`spawn` acquire it; `ref`/`unref` toggle it idempotently; terminal `Closed`/`Close`/`Exit` or pre-spawn `Error` releases it at most once).
- **Shutdown gate (H4):** `shutdown()` closes an atomic/mutex gate, stops backend tasks, clears parked queues, and releases all held refs before engine teardown. Unknown handle IDs and ID `0` **MUST** be ignored without panicking (H5).

### 5.3 Sans-IO HTTP/1.1 Codec (`ln-http::Conn`)

`ln-http` implements a strict RFC 9112 state machine over raw byte slices (`feed`/`next_event`/`encode_head`/`encode_body`/`finish`/`write_continue`/`end_of_stream`):

| Rule / Limit | Normative Behavior |
| --- | --- |
| Smuggling defenses | Reject both `Transfer-Encoding` and `Content-Length` (`400` `ERR_HTTP_PARSE` inbound, `500` `ERR_HTTP_INVALID_HEAD` outbound); reject conflicting `Content-Length`, non-decimal lengths, obs-fold, and bare CR/LF. |
| Header limits | Default `max_head_bytes = 16384` (16 KiB), `max_headers = 2000`; overflow returns `431` `ERR_HTTP_HEADERS_OVERFLOW`. |
| Header fidelity | Preserve wire order, original case, duplicates, and latin1 byte values in flat `[name, value, ...]` arrays. |
| Body framing | `BodyMode::{None, Length(u64), Chunked, Eof}`. No body on 1xx/204/304 or `HEAD`. Outbound `encode_body` drops writes on `None` and truncates at `Content-Length`. |
| Upgrade handover | Server `101` or `CONNECT` `2xx` stops parsing and emits remaining bytes via `Event::Upgrade`. |

## 6. Unified Module Resolution & Embedded Bytecode

### 6.1 Resolution Precedence (`ln-modules::Resolver`)

Both CJS (`Kind::Require`, conditions `["node", "require", "default"]`) and ESM (`Kind::Import`, conditions `["node", "import", "default"]`) share one resolver:

1. Empty specifier -> `ERR_INVALID_MODULE_SPECIFIER`.
2. `onde:*` builtins (`ONDE_MODULES`: `ffi`, `loop`, `lz4`, `plugin`, `zstd`) -> `Resolution::Onde`. Bare `ffi`/`loop` **MUST NOT** match. Unknown `onde:*` -> `ERR_UNKNOWN_BUILTIN_MODULE`.
3. `onde:plugin/<id>` -> validate `is_valid_plugin_id` (`name` or `@scope/name`, `<= 214` chars, lowercase ASCII/digits/`.`/`_`/`-`, no subpath or traversal), then search `plugin_roots` in order without upward walking.
4. `node:*` and bare Node builtins (`BUILTINS`, 42 canonical entries): builtins win over `node_modules`. `NODE_ONLY` (`["sqlite"]`) **MUST** require the `node:` prefix. Disabled Cargo features (`node-sqlite`, `node-zlib`, `node-crypto`, `node-net`, `node-tls`, `ffi`, `zstd`) fail with `ERR_UNKNOWN_BUILTIN_MODULE` naming the required feature.
5. `file:` URLs -> ESM only (CJS fails with `MODULE_NOT_FOUND`); non-local host on Unix fails with `ERR_INVALID_FILE_URL_PATH`.
6. Relative (`./`, `../`, `.`, `..`) and absolute paths -> CJS searches exact file, then `.js`, `.json`, `.cjs`, `.mjs`, `.node`, then directory `package.json#main` / `index.*`; ESM requires exact file (directories fail with `ERR_UNSUPPORTED_DIR_IMPORT`).
7. `#` imports -> enclosing `package.json#imports` (`ERR_PACKAGE_IMPORT_NOT_DEFINED`).
8. Bare specifiers -> walk ancestor `node_modules` directories. When `package.json#exports` is non-null, it exclusively controls package entrypoints (exact match, then longest-prefix single-`*` pattern, conditional objects evaluated in JSON key order via `serde_json` `preserve_order`, `null` blocks with `ERR_PACKAGE_PATH_NOT_EXPORTED`). If not found in `node_modules` and `subpath == "."`, fall back to `plugin_roots` (exact `@scope/name` or unique short name; multiple matches fail with `ERR_AMBIGUOUS_PLUGIN`).

### 6.2 Plugin Roots Precedence

`default_plugin_roots` assembles deduplicated roots in strict order:
1. Entries in `ONDE_PLUGIN_PATH` (`:`-delimited on Unix, `;` on Windows), `builtin: false`.
2. `<exe-dir>/onde-plugins` (`builtin: true`), plus `<exe-dir>/../Resources/onde-plugins` (`builtin: true`) when `exe_dir` ends with `MacOS` (macOS `.app` bundles).
3. Explicit override roots (if provided), otherwise `<project-root>/plugins` (nearest ancestor containing `onde.plugins.json` or `package.json`), else `<start>/plugins`, `builtin: false`.

### 6.3 Formats, Facades & Interop

- Format detection: `.mjs` -> `Module`, `.cjs` -> `CommonJs`, `.json` -> `Json`, `.node` -> `Native` (rejected with `ERR_DLOPEN_FAILED`), `.js` -> nearest `package.json#type` (default `CommonJs`), other extensions -> `ERR_UNKNOWN_FILE_EXTENSION` in ESM or `CommonJs` in CJS.
- CJS files are wrapped with `(function (exports, require, module, __filename, __dirname) { <src>\n})` (62-byte line-1 column offset subtracted by error reporting), after stripping UTF-8 BOM and converting leading `#!` to `//`.
- ESM importing CJS or builtins generates a facade (`export default ns;` plus `export const <name> = ns.<name>;`) from `scan_named_exports` (CJS) or `__ln_builtin_export_names` (builtins).

### 6.4 Embedded Stdlib Bytecode (ADR-0015) & Compile Cache

- **Bootstrap snapshot:** `crates/ln-runtime/build.rs` compiles minified `js/bootstrap.js` (`strip_source: false`, name `<onde:bootstrap>`) into the 25-byte `ONDESNAP\0` envelope (`ln_payload::snapshot`), then LZ4-compresses it with a 4-byte little-endian uncompressed-size prefix (`lz4_flex::block::compress_prepend_size`) to `bootstrap.bc.lz4`. Release builds default to the snapshot (and refuse `ONDE_BOOTSTRAP=source` unless compiled with `--features bootstrap-source`); debug builds default to source and honor `ONDE_BOOTSTRAP=bytecode|source`.
- **Stdlib CJS bytecode:** `build.rs` wraps every non-bootstrap file under `js/` in `cjs_wrapper`, compiles it with `strip_source: true` and canonical `<onde:...>` debug name, and writes size-prepended LZ4 raw block bytes to `<path>.bc.lz4`. Release 64-bit little-endian builds (without `bootstrap-source`) embed only `.bc.lz4`; debug and other targets embed oxc-minified JS source (unmangled).
- **User CJS compile cache (`ONDE_COMPILE_CACHE`):** Caches CJS files `>= 4096` bytes (`!filename.starts_with("<onde:")`) under `<root>/<xxh3_64(engine_stamp)>/<xxh3_128(kind,filename,src)>-<16-byte-hex-prefix>.obc`. Format: `ONDEBC01` magic (8 B), format `u16 = 2`, kind `u8 = 1`, flag `u8` (`0 = raw`, `1 = LZ4 raw block`), `source_len u64`, `payload_len u64`, `stamp_len u16`, ASCII stamp, payload. Writes serialize via `flock` and atomic `rename`; any error degrades silently to a cache miss.

## 7. `AsyncContext` Propagation (`async_hooks`)

- **Zero-cost default:** Engine hooks (`JS_SetPromiseHook`, `JS_SetAsyncFunctionHook`) are installed at boot but remain inert (`started == false`) until `node:async_hooks` is evaluated or `--async-stack-traces` is passed.
- **Identity & propagation:** `AsyncTracker` mints monotonic `i64` IDs starting at `2` (`ROOT_ID = 1`). On promise creation (`Init`), `JS_SetPromiseTag` attaches the ID and `trigger` is the parent promise's tag (for `.then()`) or `current`. Settled promise reaction jobs inherit the derived promise's tag via the engine patch (`JS_JobTag`). `JS_SetAsyncFunctionHook` pushes/pops `current` around `async` function bodies.
- **Event dispatch:** Rust emits events (`0=init`, `1=before`, `2=after`, `3=destroy`, `4=promiseResolve`) to `__ln_async_event` only for kinds enabled in the JS-managed `wants` bitmask. Exceptions thrown in hooks are caught, parked in `AsyncTracker::errors`, and routed via `uncaughtException` after the checkpoint.
- **`AsyncLocalStorage`:** Copies the store mapped to `current` into the newly initialized `id` during `init`, enabling propagation across `await`, `.then()`, timers, `nextTick`, `queueMicrotask`, and async ops.
- **`--async-stack-traces`:** Records creation frames inside async function bodies and appends up to 10 `    at async <frame>` lines via `JS_SetAsyncStackHook`.

## 8. Worker Threads, Child Processes & Signals

- **Worker threads (`worker_threads`):** Each `new Worker(...)` spawns an OS thread (`onde-worker-<tid>`, 8 MiB stack, `NEXT_THREAD_ID` starting at `1`; main thread is `0`) running a full `Isolate` connected via a parent-created `ChannelReactor`. Workers inherit `Inheritable` (`budget`, `io_threads`, `max_old_space_size` overridable via `resourceLimits.maxOldGenerationSizeMb`, `permissions`, `trace_ffi`).
- **Messaging & transfer:** Values are serialized via `JS_WriteObject2`/`JS_ReadObject2` (`JS_WRITE_OBJ_SAB | JS_WRITE_OBJ_REFERENCE`) into `Serialized { bytes, sabs: Vec<SabHandle> }`; `transferList` `ArrayBuffer`s are detached via `JS_DetachArrayBuffer` after serialization. Uncloneable values throw `DataCloneError`; deserialization errors emit `messageerror`.
- **Termination:** `worker.terminate()` sets the shared `AtomicBool` cancel token and wakes the worker; cancellation interrupts JS at the next bytecode safepoint and reports exit code `1`. `WorkerBridge::shutdown` waits up to `250 ms` per worker before detaching threads blocked in native calls.
- **Child processes & IPC (`child_process`):** `ProcBridge` delegates to `ln_io::proc::ChildService` on the shared tokio pool. Forked children receive an inherited Unix socketpair descriptor via `ONDE_IPC_FD` (attached lazily by `IpcBridge` on `IPC_COMPLETION_ID`).
- **Signals:** `SignalBridge` lazily initializes `SignalService` on the first signal listener, delivers signal numbers on `SIGNAL_COMPLETION_ID`, and holds one external loop ref while at least one signal listener is subscribed.

## 9. CLI Flags & Exit Codes (`ln-cli`)

`onde` inserts `--` before the first positional argument (`with_script_terminator`) so all trailing tokens pass verbatim to `process.argv` after the script path.

| Flag | Default | Normative Behavior |
| --- | --- | --- |
| `-e, --eval <EXPR>` | — | Evaluate classic script (`[eval]`) with global `require`; print non-`undefined` completion value. |
| `-i, --interactive` | TTY auto | Enter REPL (`ln-repl`); mutually exclusive with `FILE`, `-e`, `--check`, `--test`. |
| `--check` | `false` | Compile `FILE` (ESM or CJS wrapper) without executing; exit `0` on valid syntax. |
| `--test [PATHS...]` | `false` | Discover `test/**/*.js` + `./*.test.js` (or named paths) and execute via `node:test`. |
| `--max-microtasks <N>` | unbounded | Per-checkpoint job count limit (`Budget::max_jobs_per_checkpoint`). |
| `--microtask-timeout <MS>` | unbounded | Per-checkpoint wall-clock limit in ms (`Budget::max_wall_per_checkpoint`). |
| `--io-threads <N>` | `4` | Blocking pool size, clamped to `1..=1024`. |
| `--max-old-space-size <MB>` | unlimited | Engine heap cap in MiB (`mb.saturating_mul(1024 * 1024)` bytes). |
| `--async-stack-traces` | `false` | Enable async ancestry recording and `JS_SetAsyncStackHook`. |
| `--trace-events <FILE>` | — | Write Chrome trace JSON; buffer controlled by `--trace-buffer-mb` (default `4`, clamped `1..=512`). |
| `--trace-gc`, `--timing` | `false` | Sample heap drops between turns / print phase and op timing summary at exit. |
| `--trace-ffi[=summary\|full]` | off | Synchronous FFI trace to stderr (`require_equals = true`, bare `--trace-ffi` = `summary`). |
| `--permission`, `--permission-file <FILE>`, `--allow-*` | unconfined | Enable deny-all permission model and grant policy (see §10). |

| Exit Code | Meaning |
| --- | --- |
| `0` | Normal completion, `--help`, `--version`, or passing `--check` / `--test`. |
| `1` | Usage/CLI error, permission config error, missing entry, syntax/uncaught error, budget exceeded, OOM, or engine/payload corruption failure. |
| `78` (`EX_CONFIG`) | `Failure::AbiMismatch` (compiled-mode payload built for a different engine ABI/bytecode version/endianness/atom table). |
| `<N>` | Explicit `process.exit(N)` or `process.exitCode = N`. |

## 10. Security & Permissions

- **Loader privilege separation:** Privileged primitives (`__ln_loader`: 11 keys verified by debug assertion in `host/mod.rs`) **MUST** be captured and deleted from `globalThis` by `bootstrap.js` before user code runs; user code can only reach frozen `__ln_host`.
- **Permission enforcement (`ln-perm`):** `--permission-file` or any `--allow-*` flag without `--permission` **MUST** fail with exit `1`. `--permission-file` and `--allow-*` are mutually exclusive.
- **Read classes:** Module source loading uses `Class::Source` (exempt from `fs.read`), whereas `.json` modules use `Class::Data` (gated by `fs.read`, throwing `ERR_ACCESS_DENIED`). Under an active policy, `ln-io` resolves paths before syscalls and adds `O_NOFOLLOW` to prevent final-component symlink TOCTOU escapes.
- **Inheritance:** Workers inherit the parent's `Policy` verbatim via `Inheritable` and **MUST NOT** widen it.
- **Compile cache safety:** On Unix, `ONDE_COMPILE_CACHE` **MUST** be owned by `geteuid()` with `mode & 0o077 == 0`; otherwise caching is disabled silently because QuickJS bytecode is executable content.

## 11. Verification & Conformance

The following test harnesses enforce this specification:

```sh
cargo test -p ln-engine -p ln-sched -p ln-modules -p ln-io -p ln-http -p ln-runtime -p ln-cli
./test/run.sh                           # default suites: rust, js, conformance, differential, ffi, loop, plugins, perm, proc, async, programs, smoke, node-test, diag, features
./test/loop/run.sh                      # onde:loop poll and blocking sources
./test/async/run.sh                     # async_hooks, AsyncLocalStorage, --async-stack-traces
./test/proc/run.sh                      # child_process, IPC, signals, worker_threads
./test/perm/run.sh                      # --permission, --permission-file, worker inheritance
./test/features/run.sh                  # optional Cargo feature matrix
```
