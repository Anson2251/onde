# Permissions Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0011](../adr/0011-permissions.md), [permissions-plan.md](../plans/permissions-plan.md), [Permissions Guide](../guides/permissions.md)

---

## 1. Scope & Terminology

This specification defines the opt-in capability-based permission model implemented across `crates/ln-perm`, `crates/ln-io`, `crates/ln-runtime`, `crates/ln-cli`, and `js/lib/process.js`.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in RFC 2119.

- **Unconfined mode:** Default execution when `--permission` is not passed (`Config.inheritable.permissions == None`, `Permit::unconfined()`). Permission checks return immediately without touching a `Policy` or performing extra path resolution.
- **Confined (enforced) mode:** Execution when `--permission` is passed (`Config.inheritable.permissions == Some(Policy)`, `Permit::new(policy)`). Every gated operation **MUST** match an explicit allow-list rule or fail with `ERR_ACCESS_DENIED`.
- **Policy:** An immutable collection of nine capability grant lists (`[CapabilityGrant; 9]`), each recording its allow-list `Vec<Rule>` and `Origin`. Policies are **allow-list only**: there is no `default` field, no deny-list, and no distinct allow-all enum variant.
- **Enforcement boundary:** Because `__ln_host` is frozen on `globalThis` and reachable from user scripts, all permission enforcement **MUST** live in Rust below the JavaScript stdlib.

---

## 2. Activation Model & CLI Surface

By default (`onde script.js`), the permission model is inactive and the script runs with the invoking user's OS authority. Passing `--permission` switches the isolate to a **deny-all** baseline (`Policy::deny_all()`).

### 2.1 CLI Flags

| CLI Flag | Value | Repeatable | Maps To Capability | Notes |
| --- | --- | --- | --- | --- |
| `--permission` | *(none)* | No | *(enables model)* | Required whenever `--permission-file` or any `--allow-*` flag is present. |
| `--permission-file` | `FILE` | No | *(all from file)* | Mutually exclusive with all `--allow-*` flags. |
| `--allow-fs-read` | `PATH` | Yes | `fs.read` | Relative paths resolve against `cwd`. |
| `--allow-fs-write` | `PATH` | Yes | `fs.write` | Relative paths resolve against `cwd`. |
| `--allow-net-connect` | `ENDPOINT` | Yes | `net.connect` | Host, `host:port`, `[ipv6][:port]`, or Unix socket path. |
| `--allow-net-listen` | `ENDPOINT` | Yes | `net.listen` | Host, `host:port`, `[ipv6][:port]`, `:port`, or Unix socket path. |
| `--allow-net-resolve` | `HOST` | Yes | `net.resolve` | Hostname or `*.suffix` wildcard. |
| `--allow-child-process` | `COMMAND` | Yes | `child.spawn` | Bare executable basename or path. |
| `--allow-env` | `NAME` | Yes | `env.read` | Exact environment variable name. |
| `--allow-worker` | *(none)* | No | `worker.spawn` | Boolean toggle (`Rule::Any`). |
| `--allow-ffi` | *(none)* | No | `ffi.load` | Boolean toggle (`Rule::Any`). |

### 2.2 Mutual Exclusion & CLI Error Rules

1. If `--permission` is **not** set and `--permission-file` or any `--allow-*` flag is passed, the CLI **MUST** exit with status `1` and print `--permission is required with --permission-file or --allow-*`.
2. If both `--permission-file` and any `--allow-*` flag are passed, the CLI **MUST** exit with status `1` and print `--permission-file and --allow-* cannot be combined; use one grant channel`.
3. Any policy file I/O, security, JSON parse, or rule validation error **MUST** abort startup with exit status `1` (`onde: permissions: ...`); the CLI **MUST NOT** fall back to unconfined mode.
4. All value-taking permission flags (`--permission-file`, `--allow-fs-read`, `--allow-fs-write`, `--allow-net-connect`, `--allow-net-listen`, `--allow-net-resolve`, `--allow-child-process`, `--allow-env`) **MUST** appear in `VALUED` in `crates/ln-cli/src/main.rs` so script-terminator (`--`) insertion does not treat a grant value as the script filename.
5. When `--permission` is active and `--timing` is enabled, policy construction latency **MUST** be recorded under the `permissions` timing row (`DiagnosticsConfig.setup_micros`).

---

## 3. Policy File Format & Security Validation

### 3.1 File Security Checks (`Policy::from_file`)

A policy file is treated as a security input. Before parsing, `Policy::from_file` **MUST** enforce:

1. **Canonicalization:** Resolve the path via `fs::canonicalize` (symlinks to a valid policy file are followed and resolved). Failure is fatal (`cannot open`).
2. **Regular file:** `metadata.is_file()` **MUST** be `true`. Directories, FIFOs, sockets, and device nodes **MUST** be rejected (`not a regular file`).
3. **Size limit:** `metadata.len()` **MUST NOT** exceed `MAX_POLICY_BYTES` (`1024 * 1024` bytes = 1 MiB). Larger files **MUST** be rejected before reading (`larger than 1048576 bytes`).
4. **Unix write permissions:** On `#[cfg(unix)]`, `metadata.permissions().mode() & 0o022` **MUST** equal `0` (neither group-writable nor world-writable). Non-zero bits **MUST** be rejected (`group- or world-writable`).
5. **Relative path base:** All relative path grants in the file **MUST** resolve against the canonicalized policy file's parent directory (defaulting to `/`), never the caller's working directory.

### 3.2 Syntax & Schema

The file format is UTF-8 JSON with C-style comments (`//` line comments and `/* ... */` block comments), stripped via `json_comments::StripComments` with `CommentSettings::c_style()` replacing comments with spaces to preserve 1-based line and column numbers. Hash comments (`#`) and trailing commas **MUST** be rejected.

The root value **MUST** be a JSON object parsed with `#[serde(deny_unknown_fields)]` at both the root and every nested capability group object. Any unknown key, wrong type, or `null` section value **MUST** fail parsing. Omitted keys default to empty allow-lists (`[]`) or `false` (denied). `{}` is a valid deny-all policy.

```jsonc
{
  // Relative paths resolve against this file's canonical parent directory.
  "fs": {
    "read": ["./data", "/usr/share/zoneinfo"],
    "write": ["./cache"]
  },
  "net": {
    "connect": ["api.example.com:443", "*.internal.example.com", "[::1]:9000", "./ipc.sock"],
    "listen": [":8080", "127.0.0.1:0"],
    "resolve": ["api.example.com"]
  },
  "child_process": { "spawn": ["git", "/usr/bin/make"] },
  "worker": { "spawn": true },
  "env": { "read": ["PORT", "NODE_ENV"] },
  "ffi": { "load": true }
}
```

| Capability ID | Policy File Key | JSON Type | Empty / Absent Meaning |
| --- | --- | --- | --- |
| `fs.read` | `fs.read` | `string[]` | Denied |
| `fs.write` | `fs.write` | `string[]` | Denied |
| `net.connect` | `net.connect` | `string[]` | Denied |
| `net.listen` | `net.listen` | `string[]` | Denied |
| `net.resolve` | `net.resolve` | `string[]` | Denied |
| `child.spawn` | `child_process.spawn` | `string[]` | Denied |
| `worker.spawn` | `worker.spawn` | `boolean` | Denied (`false`) |
| `env.read` | `env.read` | `string[]` | Denied |
| `ffi.load` | `ffi.load` | `boolean` | Denied (`false`) |

After JSON deserialization, `spans::capability_lines` scans the comment-stripped text to record the 1-based line number of each present two-level capability key so denial origins cite `<canonical-path>:<line>`. An absent capability key cites `<canonical-path>` without a line number.

---

## 4. Capabilities & Resource-Matching Rules

### 4.1 Filesystem (`fs.read`, `fs.write`)

- **Grant resolution (`resolve_grant`):** Empty strings and NUL bytes (`\0`) **MUST** be rejected. Relative paths join to the grant base (policy file directory or canonicalized `cwd`), undergo lexical `.`/`..` normalization (`normalize_lexical`), and canonicalize their deepest existing ancestor (`canonicalize_as_far_as_possible`) while appending non-existent trailing components unchanged.
- **Prefix matching (`PathRule::matches`):** Matching uses `Path::starts_with`, which compares path components rather than raw byte prefixes (`/data` matches `/data` and `/data/a`, never `/database`). Comparisons are case-sensitive with no Unicode normalization (NFC/NFD mismatches fail closed). Globs are not supported.
- **Separation:** `fs.write` **MUST NOT** imply `fs.read`, and `fs.read` **MUST NOT** imply `fs.write`.
- **Late resolution & `O_NOFOLLOW`:** For every `ln_io::Op`, `Permit::resolve_op` runs on the pool thread immediately before the syscall, rewrites the `Op` to the resolved path(s), and executes `open(2)` with `O_NOFOLLOW | O_CLOEXEC` while enforced:
  - *Read class (`resolve_read`):* `fs::canonicalize` when `follow == true`; `resolve_link` (canonicalize parent, keep final component) when `follow == false`.
  - *Link class (`resolve_link`):* Used for `Rm`, `Rmdir`, `Unlink`, `Readlink`, `Rename.from`, and `Link.existing`.
  - *Create class (`resolve_create`):* Canonicalize full path if it exists; otherwise canonicalize deepest existing ancestor, append remaining components, and inspect each appended prefix with `symlink_metadata`—refusing any symlink below the ancestor with `ERR_ACCESS_DENIED` (`fs.write`, policy `"a symlink sits below the granted path"`).

#### Exhaustive `ln_io::Op` Classification

The `match` over `ln_io::Op` in `Permit::resolve_op` has no wildcard arm so every new op fails compilation until classified:

| Required Capability | Ops |
| --- | --- |
| `fs.read` | `ReadFile`, `Readdir`, `Stat` (respects `follow`), `Statfs`, `Access`, `Readlink`, `Realpath` |
| `fs.write` | `WriteFile`, `AppendFile`, `Mkdir`, `Mkdtemp` (checks target directory or parent), `Rm`, `Rmdir`, `Unlink`, `Chmod` (respects `follow`), `Chown` (respects `follow`), `Truncate` (uses `open(O_NOFOLLOW)` + `ftruncate`), `Symlink` (link path only), `Utimes` (respects `follow`) |
| `fs.read` + `fs.write` | `CopyFile` (`fs.read` on `src`, `fs.write` on `dst`) |
| `fs.write` (both paths) | `Rename` (`from`, `to`), `Link` (`existing`, `new_path`) |
| `Open` (flag-mask rule) | Write required if `flags & (O_WRONLY \| O_RDWR \| O_CREAT \| O_TRUNC \| O_APPEND) != 0`; Read required if `flags & O_ACCMODE != O_WRONLY`. When `O_CREAT` is set, `fs.write` is additionally checked on `resolved.parent()`. |
| Descriptor table (§4.2) | `Fstat`, `Fsync`, `Fdatasync`, `Close` (`FdNeed::Any`); `Read` (`FdNeed::Read`); `Write`, `Ftruncate`, `Fchmod`, `Fchown`, `Futimes` (`FdNeed::Write`) |
| `net.resolve` | `Lookup` (literal IP addresses exempt) |

#### Module Loader & SQLite Filesystem Gates

- **Module reads (`modules::read_class`):** `Class::Source` (CJS/ESM source files, embedded builtins, and `package.json` resolution metadata) is exempt from `fs.read`. `Class::Data` (JSON/data modules) canonicalizes the path, checks `fs.read`, and opens with `O_NOFOLLOW` on Unix.
- **`node:sqlite` (`host/sqlite.rs`):** Opening a file-backed database checks `fs.read` on the resolved path, plus `fs.write` unless `readOnly: true`. Under enforcement, `file:` URIs **MUST** be rejected with `ERR_ACCESS_DENIED`. Before opening, the runtime inspects `<resolved>-journal`, `<resolved>-wal`, and `<resolved>-shm` with `symlink_metadata` and **MUST** refuse with `ERR_ACCESS_DENIED` (`fs.write`) if any is a symlink. `backupInit` resolves the destination via `resolve_create`, refuses `file:` URIs, and checks `fs.write`. `:memory:` is exempt from filesystem checks.

### 4.2 Per-Isolate Descriptor Table

While enforced, `Permit` maintains a synchronized `FdTable` mapping `fd: i32` to `FdMode { read: bool, write: bool }`:

- **Boot seeding:** `Isolate::new` seeds fd `0` (`READ`), fd `1` (`WRITE`), fd `2` (`WRITE`), and `ONDE_IPC_FD` (`READ_WRITE`, when present).
- **Lifecycle:** Successful `Op::Open` records `FdMode::from_open_flags(flags)` (using the §4.1 write flag mask). Successful `Op::Close` removes the entry.
- **Enforcement:** Bare-fd `Op` variants, `host.writeFd` (`FdNeed::Write`), and `StdioMode::Fd(fd)` in `ChildService::spawn_with_ipc_child` (`FdNeed::Any`) **MUST** fail with `ERR_ACCESS_DENIED` if the descriptor is absent from the table or lacks the required mode.

### 4.3 Network (`net.connect`, `net.listen`, `net.resolve`)

#### Endpoint & Host Grammar

| Grant Form | Accepted By | Semantics |
| --- | --- | --- |
| `host` | `net.connect`, `net.listen`, `net.resolve` | Case-insensitive hostname (trailing `.` stripped); any port for connect/listen. |
| `*.suffix` | `net.connect`, `net.listen`, `net.resolve` | Subdomain wildcard; requires at least one non-empty label before `.suffix` (apex `suffix` is **NOT** matched). Leading `*.` is the only valid wildcard position. |
| `host:port`, `*.suffix:port` | `net.connect`, `net.listen` | Host/wildcard restricted to exact `u16` port (`0..=65535`, ASCII digits only). |
| `ipv4[:port]`, `[ipv6][:port]` | `net.connect`, `net.listen` | Literal IP rule (`HostPattern::Ip`). Unbracketed IPv6 literals (>1 colon) **MUST** be rejected. |
| `:port` | `net.listen` only | `HostPattern::Any` + exact `port`. **MUST** be rejected for `net.connect` (`an omitted host is listen-only`). |
| `/...`, `./...`, `../...`, `.`, `..` | `net.connect`, `net.listen` | Parsed as `Rule::UnixPath(PathRule)` via `resolve_grant`; Unix sockets are gated under `net.*`, never `fs.*`. |

Port `0` is matched literally (not as a wildcard): `:0` grants ephemeral port `0` only and does not match `:8080`. `net.resolve` **MUST** reject paths, ports, brackets, and literal IP addresses.

#### Runtime Matching & Resolution Order

1. **Pre-resolution check:** Before calling `lookup_host` in TCP `connect`, TCP `listen`, or `dns.lookup`, if `host` is non-empty and does not parse as an `IpAddr`, the runtime **MUST** check `Request::Host { host }`.
2. **Implied resolve:** `Request::Host { host }` succeeds if matched by a `net.resolve` rule **or** by any name/wildcard `EndpointRule` (or `Rule::Any`) in `net.connect` or `net.listen`. Literal IP endpoint grants **MUST NOT** imply `net.resolve`.
3. **Candidate filtering:** After resolution, each candidate `SocketAddr` is checked via `Request::Endpoint` (`allowed_endpoints`):
   - `HostPattern::Any` matches if the port matches.
   - `HostPattern::Ip` matches if `address.ip() == expected` and port matches (regardless of hostname).
   - `HostPattern::Name` / `Wildcard` matches if `host` matches and port matches.
   - Denied candidates are skipped; if all candidates are denied, the operation **MUST** fail with `ERR_ACCESS_DENIED` rather than a connection error.
4. **Unix sockets:** `connect` resolves the path via `resolve_read(..., true)` and checks `Request::Unix` under `NetConnect`; `listen` resolves via `resolve_create` and checks `Request::Unix` under `NetListen`.

### 4.4 Child Processes (`child.spawn`)

- **Grant parsing (`ExecRule::parse`):** Empty strings and NUL bytes are rejected. Values containing `/` or `\` are resolved via `resolve_grant` into `ExecRule::Path(PathBuf)` (exact path equality). Bare names without separators become `ExecRule::Basename(String)` (matches `resolved.file_name()`).
- **Spawn check:** Under enforcement, `ChildService::spawn_with_ipc_child` resolves the program (canonicalizing paths with separators, or searching `PATH` for a regular executable file with mode `& 0o111 != 0` for bare names), checks `Request::Executable { resolved }`, and replaces `options.program` with the resolved path. Shell-mode `exec`/`execFile` resolves to `/bin/sh`, so a grant for `git` does not authorize `exec("git ...")`.
- **Signals (`process.kill`):** `host.kill` checks `Request::AnyGrant { capability: Capability::ChildSpawn }`; any `child.spawn` grant permits signaling.

### 4.5 Workers (`worker.spawn`)

Boolean toggle (`Request::Toggle { capability: Capability::WorkerSpawn }`), checked synchronously in `host.worker` `"spawn"` before spawning the worker thread.

### 4.6 Environment Variables (`env.read`)

- **Grant validation (`validate_env_name`):** Rejects empty strings, `=`, and NUL bytes.
- **Matching:** Exact string equality (`granted == name`).
- **Enforcement:** `host.env()` filters `std::env::vars()` through `permit.allows(&Request::Env { name })` when constructing `process.env` (and JS strips `ONDE_IPC_FD`). Mutating `process.env` in JS is not gated.

### 4.7 Native Code (`ffi.load`)

Boolean toggle (`Request::Toggle { capability: Capability::FfiLoad }`), checked by:
- `host.ffi.load` (`onde:ffi` `dlopen`) before invoking the platform dynamic loader;
- `host.sqlite` `open` when `allowExtension: true` (on file-backed databases), `enableLoadExtension(true)`, and `loadExtension(path, entryPoint?)`.

---

## 5. Denial Format (`ERR_ACCESS_DENIED`)

Every permission refusal produces a `NodeError` with `code = "ERR_ACCESS_DENIED"`, `name = "Error"`, and `denial: Some(DenialPayload)`, materialized into a JS `Error` by `node_error_object`:

| Property | Type | Value |
| --- | --- | --- |
| `code` | `string` | `"ERR_ACCESS_DENIED"` |
| `capability` | `string` | Canonical capability ID (e.g., `"fs.read"`, `"ffi.load"`) |
| `resource` | `string` | Resolved path, `host:port` / `[ipv6]:port` / `*:port`, hostname, env var name, `"fd <N>"`, or `"*"` for toggles / `AnyGrant` |
| `policy` | `string` | `"<command line>"`, `"<canonical-file>:<line>"`, `"<canonical-file>"`, or a gate-specific reason (e.g., symlink / fd-table / URI refusal) |
| `message` | `string` | `"<capability> is denied for '<resource>' by <policy>"`, or `"<capability> is denied by <policy>"` when `resource == "*"` |

`node_error_object` is used uniformly across synchronous throws, async callback errors, promise rejections, and handle `error` events. Because path resolution precedes matching, a non-existent path on a read operation reports `ENOENT` rather than `ERR_ACCESS_DENIED`.

---

## 6. Runtime Introspection (`process.permission.has`)

`process.permission` is installed as a frozen object (`Object.freeze({ has })`) on `process` in both confined and unconfined runs, exposing the host matcher read-only (`host.permissionHas`).

1. **Argument validation:** `scope` **MUST** be a `string`, and `reference` (if not `undefined`) **MUST** be a `string`; otherwise `has()` throws `TypeError` with `code = "ERR_INVALID_ARG_TYPE"`.
2. **Recognized scopes:** The nine canonical capability IDs plus Node compatibility aliases `"child"` (`child.spawn`) and `"worker"` (`worker.spawn`). Any unknown `scope` **MUST** return `false` even when unconfined.
3. **Evaluation per capability:**
   - `worker.spawn` / `worker`, `ffi.load`: Ignores `reference`; returns `permit.allows(&Request::Toggle { capability })` (`true` when unconfined).
   - `fs.read`, `fs.write`: Requires `reference` (returns `false` if omitted); resolves via `resolve_create(reference, "access")` and queries `Request::Path`.
   - `net.resolve`: Requires `reference`; returns `true` if `reference` parses as an `IpAddr`, otherwise queries `Request::Host`.
   - `net.connect`, `net.listen`: Requires `reference`; parses `SocketAddr` directly or splits `host[:port]` (defaulting omitted port to `0`) and queries `Request::Endpoint`.
   - `child.spawn` / `child`: Requires `reference`; canonicalizes via `resolve_read` (falling back to the raw `Path` if non-existent) and queries `Request::Executable`.
   - `env.read`: Requires `reference`; queries `Request::Env { name }`.

---

## 7. Worker Inheritance & Host Surface Exemptions

### 7.1 Worker Inheritance

`Config.inheritable: Inheritable` groups `budget`, `io_threads`, `max_old_space_size`, `permissions`, and `trace_ffi`. Worker threads are constructed exclusively via `Inheritable::into_config` / `Config::child_of`, which clones `permissions` verbatim into the worker isolate. A worker **MUST NOT** widen or disable its inherited policy.

Child processes (`child_process.spawn` / `fork`) do **NOT** inherit the permission policy; granting `child.spawn` authorizes arbitrary execution of the granted executable.

### 7.2 Privileged Loader Split & Exemptions

At bootstrap, loader primitives (`platform`, `resolve`, `metaResolve`, `readSource`, `readData`, `hasBuiltin`, `evalBuiltin`, `builtinNames`, `builtinUnavailable`, `nodeOnlyBuiltins`, `evalCjs`) are placed on a separate global `__ln_loader`, captured by `js/lib/loader.js`, and deleted before user code executes (`__ln_host` is frozen).

Deliberately exempt host operations (documented in `crates/ln-runtime/src/host/mod.rs` and enforced by `permissions_scan`): `host.write` to stdout/stderr, `host.chdir`, informational getters (`cwd`, `osInfo`, `pid`, `ppid`, `platform`, `memoryUsage`, `cpuUsage`, `hrtimeNs`), timers/immediates/`nextTick`, `async_*` hooks, `exit`/`setExitCode`, `host.ipc`, `host.signal` handler registration, and CPU-only compute (`crypto`, `text`, `buffer`, `zlib`, `lz4`, `zstd`).

---

## 8. Security & Permissions

### Threat Model

The adversary is the JavaScript program itself, executing concurrently with the runtime's I/O pool. It may create symlinks, unlink files, and race its own async ops. Late resolution in `Op::execute` combined with `O_NOFOLLOW` prevents final-component symlink swaps between check and `open(2)`.

### Explicit Non-Goals & Known Boundaries

- **Not an OS kernel sandbox:** For hostile untrusted code, `--permission` **SHOULD** be combined with OS-level isolation (containers, namespaces, seccomp, or VMs).
- **Residual filesystem races:** Directory renames between path resolution and `open(2)` (closing this requires dirfd-pinned `openat` / Linux `openat2(RESOLVE_BENEATH)`), and path-taking metadata syscalls (`chmod`, `chown`, `utimes` with `follow: true`) remain documented residual races.
- **Hard links:** Pre-existing hard links into a granted directory cannot be distinguished by path-based checks; creating new hard links requires `fs.write` on both paths.
- **Spawned processes & native code:** Once `child.spawn` or `ffi.load` is granted, the spawned process or loaded native library executes outside `onde`'s permission mediation.
- **Platforms:** Enforcement targets macOS and Linux; Windows is best-effort (`cfg(unix)` guards mode checks and `O_NOFOLLOW`).
- **Compiled standalone apps (`ondec`):** Runtime permission flags are not supported on standalone `ondec` binaries (deferred per ADR-0011 §11).

---

## 9. Verification & Conformance

The following test harnesses enforce this specification:

| Harness / Command | Coverage |
| --- | --- |
| `cargo test -p ln-perm` | Capability IDs, lexical normalization, `PathRule`/`HostPattern`/`EndpointRule`/`ExecRule`, JSONC parsing, file security checks (`MAX_POLICY_BYTES`, mode `0o022`), line-number spans. |
| `cargo test -p ln-io` | `Permit` fd table, `Op` classification, `O_NOFOLLOW`, `allowed_endpoints`, `child.spawn` resolution. |
| `cargo test -p ln-runtime --test permissions_scan` | Static source scan across `ln-runtime`, `ln-io`, `ln-sqlite`, `ln-modules` ensuring every I/O primitive sits in an allow-listed chokepoint with zero stale entries. |
| `cargo test -p ln-runtime` | End-to-end isolate tests: `ERR_ACCESS_DENIED` properties, JSON/ESM loader split, SQLite gates & `file:` URI refusal, worker policy inheritance (`a_worker_inherits_the_permission_policy`). |
| `cargo test -p ln-cli` | CLI flag validation and REPL permission confinement (`repl_respects_permission_confinement`). |
| `./test/perm/run.sh` | Full permission integration suite: CLI matrix (`test/perm/cli.sh`), frozen `__ln_host` / deleted `__ln_loader` inventory (`test/perm/cases/inventory.js`), deny-all conformance manifest (`test/perm/deny-all.sh`), and 400-iteration async symlink race (`test/perm/race.js`). |
