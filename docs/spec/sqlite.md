# `node:sqlite` Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [sqlite-plan.md](../plans/sqlite-plan.md), [node-sqlite-api.md](../research/node-sqlite-api.md), [ADR-0011](../adr/0011-permissions.md), [Compatibility Reference](../reference/compat.md)

---

## 1. Scope & Terminology

This specification normatively defines `onde`'s `node:sqlite` built-in module, covering module exports, bundled SQLite version and compile features, connection and statement lifecycles, JS↔SQLite value conversion, parameter binding, user-defined functions, sessions, virtual tables, backup, permission gating, error codes, and deliberate divergences from Node.js.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as described in RFC 2119.

- **Node-Only Builtin:** `sqlite` is registered in `ln_modules::builtin::NODE_ONLY` (`crates/ln-modules/src/builtin.rs`). Callers **MUST** import it as `"node:sqlite"`; bare `"sqlite"` **MUST** fall through to `node_modules` and `module.isBuiltin("sqlite")` **MUST** return `false` (`module.isBuiltin("node:sqlite") === true`).
- **Cargo Feature Gate:** `node:sqlite` is controlled by the `node-sqlite` Cargo feature (default **on** in `ln-runtime` and `ln-cli`). When disabled, `__ln_host.sqlite` is absent, `process.versions.sqlite` is omitted, and importing `"node:sqlite"` fails with `ERR_UNKNOWN_BUILTIN_MODULE` naming the missing `node-sqlite` feature.

---

## 2. Bundled SQLite Build & Module Exports

### 2.1 SQLite Engine & Compile Features

`crates/ln-sqlite` pins `rusqlite = "=0.40.2"` with `default-features = false` and links the bundled SQLite **3.53.2** amalgamation (`libsqlite3-sys` 0.38.2) statically with the following Cargo/SQLite features enabled:

`bundled`, `backup`, `serialize`, `limits`, `column_decltype`, `column_metadata`, `functions`, `window`, `session`, `load_extension`, `vtab`.

`process.versions.sqlite` **MUST** expose `sqlite3_libversion()` via `__ln_host.sqlite.version()`.

### 2.2 Module Exports (`js/lib/sqlite.js`)

| Export | Kind | Description |
| --- | --- | --- |
| `Database` | Class | Synchronous SQLite connection handle. |
| `DatabaseSync` | Alias | Strict alias (`DatabaseSync === Database`). |
| `Statement` | Class | Prepared statement handle. |
| `StatementSync` | Alias | Strict alias (`StatementSync === Statement`). |
| `Session` | Class | Changeset/patchset recording session returned by `db.createSession()`. |
| `constants` | Object | 45 integer SQLite constants (changeset conflict/resolution codes, authorizer result codes, and 34 authorizer action codes `SQLITE_COPY`..`SQLITE_RECURSIVE`). |
| `backup` | Async Function | `backup(sourceDb, path[, options]) -> Promise<number>`. |

`SQLTagStore` is an internal class returned exclusively by `database.createTagStore([maxSize])` and is **not** exported on the module namespace.

---

## 3. `Database` Connection & Options

### 3.1 Constructor: `new Database(path[, options])`

`path` **MUST** be a `string` (without NUL bytes), a `file:` `URL` (converted via `url.fileURLToPath`), or an `ArrayBuffer` / `ArrayBufferView` decoded as UTF-8 (without NUL bytes); otherwise **MUST** throw `ERR_INVALID_ARG_TYPE`. Special paths `":memory:"` (in-memory) and `""` (SQLite temporary database) are passed through. Open flags always include `SQLITE_OPEN_URI`, plus `SQLITE_OPEN_READ_ONLY` when `readOnly: true` or `SQLITE_OPEN_READ_WRITE | SQLITE_OPEN_CREATE` otherwise.

| Option | Type | Default | Semantics |
| --- | --- | --- | --- |
| `open` | `boolean` | `true` | Open immediately in constructor; if `false`, caller opens later via `db.open()`. |
| `readOnly` | `boolean` | `false` | Open read-only without creating missing files. |
| `enableForeignKeyConstraints` | `boolean` | `true` | Configures `SQLITE_DBCONFIG_ENABLE_FKEY`. |
| `enableDoubleQuotedStringLiterals` | `boolean` | `false` | Configures `SQLITE_DBCONFIG_DQS_DML` and `SQLITE_DBCONFIG_DQS_DDL`. |
| `allowExtension` | `boolean` | `false` | Permits subsequent `enableLoadExtension(true)` calls. |
| `timeout` | integer ≥ `0` | `0` | Busy timeout in ms (`sqlite3_busy_timeout`, clamped to `u32::MAX`). |
| `readBigInts` | `boolean` | `false` | Default `readBigInts` inherited by `prepare()`. |
| `returnArrays` | `boolean` | `false` | Default `returnArrays` inherited by `prepare()`. |
| `allowBareNamedParameters` | `boolean` | `true` | Default bare named-parameter binding inherited by `prepare()`. |
| `allowUnknownNamedParameters` | `boolean` | `false` | Default unknown named-parameter policy inherited by `prepare()`. |
| `defensive` | `boolean` | `true` | Configures `SQLITE_DBCONFIG_DEFENSIVE`. |
| `limits` | `object` | `{}` | Initial `sqlite3_limit` values (`0..` integer or `Infinity` → `2147483647`). |

**Supported `database.limits` keys (11):** `length`, `sqlLength`, `column`, `exprDepth`, `compoundSelect`, `vdbeOp`, `functionArg`, `attach`, `likePatternLength`, `variableNumber`, `triggerDepth`.

### 3.2 Connection Lifecycle & Methods

- `isOpen` (`boolean`), `isTransaction` (`sqlite3_get_autocommit() === 0`), `limits` (live getter/setter proxy object).
- `open()`: Opens a closed/deferred connection using the constructor's stored options; throws `ERR_INVALID_STATE` if already open.
- `close()`: Finalizes all prepared statements, deletes all sessions, clears the authorizer, closes the SQLite connection, and frees virtual-table module structs; throws `ERR_INVALID_STATE` if not open.
- `[Symbol.dispose]()`: Idempotent close (no-op if already closed).
- `exec(sql)`: Executes one or more SQL statements via `execute_batch`; stops at first error (prior statements remain committed). Returns `undefined`.
- `prepare(sql[, options])`: Compiles the **first** SQL statement via `sqlite3_prepare_v3` (ignoring trailing statements); throws `ERR_INVALID_ARG_VALUE` if `sql` contains no statements. `options` overrides `readBigInts`, `returnArrays`, `allowBareNamedParameters`, `allowUnknownNamedParameters`, and sets `persistent` (`SQLITE_PREPARE_PERSISTENT`, default `false`).
- `location([dbName = "main"])`: Returns absolute filename via `sqlite3_db_filename`, or `null` for in-memory/temporary databases.
- `serialize([dbName = "main"])`: Returns a `Uint8Array` copy of `sqlite3_serialize`.
- `deserialize(buffer[, { dbName = "main" }])`: Finalizes all prepared statements on the connection first (even if deserialization fails), rejects empty buffers (`ERR_INVALID_ARG_VALUE`), and replaces `dbName` via `sqlite3_deserialize(..., flags = 0)` with a SQLite-allocated buffer freed when the connection closes.
- `enableDefensive(active)`: Toggles `SQLITE_DBCONFIG_DEFENSIVE`.
- `createTagStore([maxSize = 1000])`: Returns an LRU-cached `SQLTagStore` (`maxSize` must be a positive integer) providing tagged-template `run`/`get`/`all`/`iterate`, `clear()`, `size`, `capacity`, and `db`.

---

## 4. Value Mapping & Parameter Binding

### 4.1 JS ↔ SQLite Type Mapping

| JS Input (Bind) | SQLite Storage Class | SQLite Output (`readBigInts: false`) | SQLite Output (`readBigInts: true`) |
| --- | --- | --- | --- |
| `null`, `undefined`, `NaN` | `NULL` | `null` | `null` |
| `boolean` | `INTEGER` (`1` / `0`) | `number` | `bigint` |
| `number` (non-`NaN`, incl. `±Infinity`) | `REAL` (affinity may coerce) | `number` | `number` |
| `bigint` (`-2^63 .. 2^63 - 1`) | `INTEGER` | `number` (or `ERR_OUT_OF_RANGE` if `\|v\| > 2^53 - 1`) | `bigint` |
| `string` | `TEXT` (UTF-8) | `string` | `string` |
| `Uint8Array` / `Buffer` / `ArrayBuffer` | `BLOB` | `Uint8Array` | `Uint8Array` |

- Binding a `bigint` outside signed 64-bit range **MUST** throw `TypeError` (`ERR_INVALID_ARG_VALUE`).
- Binding text or blob exceeding `2,147,483,647` bytes **MUST** throw `ERR_INVALID_ARG_VALUE`.
- Binding any unsupported JS value (e.g. Symbol, Function, plain object in positional slot) **MUST** throw `ERR_INVALID_ARG_TYPE`.
- In UDF/aggregate/vtab return conversion (`result_to_sql`), `boolean` is **rejected** with `ERR_SQLITE_ERROR` (matching Node.js).

### 4.2 Parameter Splitting & Resolution (`crates/ln-sqlite/src/statement.rs`)

Before every execution, `sqlite3_clear_bindings` clears prior bindings and bumps the statement's `generation` counter (invalidating any active iterator).

1. **Argument Split:** If `args[0]` is a non-null `object` that is neither an `ArrayBuffer`/`SharedArrayBuffer` nor an `ArrayBufferView`, its own enumerable keys (`Object.keys(args[0])`) are bound as **named parameters** and `args.slice(1)` are bound as **anonymous positional parameters**. Otherwise all `args` are anonymous positional parameters.
2. **Named Parameters:** Exact match (`:k`, `$k`, `@k`) wins. If not found and `allowBareNamedParameters` is `true` and the key does not start with `$`, `:`, or `@`, all three prefixes are tried; **2+ distinct matching indices** fail with `ERR_INVALID_STATE` (`Cannot create bare named parameter ...`). An unresolved key is ignored if `allowUnknownNamedParameters` is `true`, else fails with `ERR_INVALID_STATE` (`Unknown named parameter ...`).
3. **Anonymous Positional Parameters:** Bound strictly to `?` and `?NNN` slots in parameter-index order (never to `:name`/`$name`/`@name`). Excess positional arguments fail with `ERR_SQLITE_ERROR` (`errcode: 25`, `"column index out of range"`). Omitted slots remain `NULL`.

---

## 5. `Statement` Execution & Introspection

Every method except `set*()` validates that the statement has not been finalized (`ERR_INVALID_STATE`).

| Method / Getter | Behavior |
| --- | --- |
| `run(...args)` | Steps once, resets (retaining bindings for `expandedSQL`), returns null-prototype `{ changes, lastInsertRowid }` (`number` or `bigint` per `readBigInts`). |
| `get(...args)` | Steps once, resets, returns `undefined` on `SQLITE_DONE` or one shaped row (null-prototype object, or value array if `returnArrays: true`). |
| `all(...args)` | Steps until `SQLITE_DONE`, resets, returns array of shaped rows. |
| `iterate(...args)` | Eagerly executes the first step, captures `generation`, and returns an iterable iterator (`next()`, `return()`, `[Symbol.iterator]()`) yielding null-prototype `{ done, value }` (`value: null` when done). Re-binding/re-executing the statement bumps `generation`; subsequent `next()` throws `ERR_INVALID_STATE: iterator was invalidated`, while `return()` is a safe no-op returning `{ done: true, value: null }`. |
| `columns()` | Returns array of null-prototype `{ column, database, name, table, type }` objects (`null` where SQLite reports no metadata, e.g. expressions). |
| `stat(counter)` / `resetStats()` | Queries/resets `sqlite3_stmt_status` counters: `fullscanStep`, `sort`, `autoindex`, `vmStep`, `reprepare`, `run`, `filterMiss`, `filterHit`, `memused` (`resetStats` skips `memused`). |
| `sourceSQL` / `expandedSQL` | `sqlite3_sql` and `sqlite3_expanded_sql` (with most recent bindings substituted). |
| `setReadBigInts(bool)`, `setReturnArrays(bool)`, `setAllowBareNamedParameters(bool)`, `setAllowUnknownNamedParameters(bool)` | Mutate per-statement settings (`ERR_INVALID_ARG_TYPE` for non-boolean). |
| `close()` / `[Symbol.dispose]()` | Finalize statement (`close()` throws `ERR_INVALID_STATE` if already finalized; `[Symbol.dispose]()` is idempotent). |

---

## 6. Callbacks, Sessions, Virtual Tables, Extensions & Backup

- **User-Defined Functions (`db.function(name[, options], fn)` & `db.aggregate(name, options)`):** Re-entrant synchronous trampolines (`CallbackScope`) restore the active `js::Ctx` without losing pending JS exceptions. Options: `deterministic`, `directOnly`, `varargs` (`arity = -1`), `useBigIntArguments`. Providing `options.inverse` registers a SQLite window function (`sqlite3_create_window_function`).
- **Authorizer (`db.setAuthorizer(cb | null)`):** Invokes `cb(action, arg1, arg2, dbName, trigger)` returning `SQLITE_OK` (`0`), `SQLITE_DENY` (`1`), or `SQLITE_IGNORE` (`2`). Exceptions or panics return `SQLITE_DENY` and re-raise the JS exception after the host call.
- **Sessions (`db.createSession([{ table, db }])`, `db.applyChangeset(bytes[, { filter, onConflict }])`):** `Session` provides `changeset()`, `patchset()`, `close()`, and `[Symbol.dispose]()`. `applyChangeset` returns `true` on completion or `false` when a conflict callback returns `SQLITE_CHANGESET_ABORT` (`2`, the default).
- **Virtual Tables (`db.createModule(name, { columns, rows, directOnly?, useBigIntArguments? })`):** `columns` is a non-empty array of `{ name, type: "INTEGER"|"TEXT"|"REAL"|"BLOB"|"ANY", hidden?: boolean }`. Hidden columns serve as positional equality arguments to `rows(...args)`; `xFilter` eagerly materializes the returned iterable of row arrays.
- **Extensions (`db.enableLoadExtension(allow)`, `db.loadExtension(path[, entryPoint])`):** `enableLoadExtension(true)` fails with `ERR_INVALID_STATE` unless `allowExtension: true` was passed to `Database`. `loadExtension` fails with `ERR_INVALID_STATE` unless `enableLoadExtension(true)` is active, and reports `sqlite3_load_extension` errors as `ERR_LOAD_SQLITE_EXTENSION` (without `errcode`/`errstr`).
- **Backup (`backup(sourceDb, targetPath[, { rate = 100, source = "main", target = "main", progress }])`):** Copies `rate` pages per turn on the isolate thread, invoking `progress({ totalPages, remainingPages })` and yielding via `setImmediate` between batches; resolves to total page count.

---

## 7. Security & Permissions

When `--permission` is active (`crates/ln-runtime/src/host/sqlite.rs`, `callbacks.rs`):

| Operation | Required Capability | Additional Constraints |
| --- | --- | --- |
| `new Database(path)` / `db.open()` (`readOnly: false`) | `fs.read` + `fs.write` on `path` | `file:` URIs **MUST** be rejected with `ERR_ACCESS_DENIED`. Symlinks at `<path>-journal`, `<path>-wal`, or `<path>-shm` **MUST** be rejected (`ERR_ACCESS_DENIED`, `fs.write`). `":memory:"` and `""` bypass path checks. |
| `new Database(path, { readOnly: true })` | `fs.read` on `path` | Same `file:` URI and side-file symlink rejections. |
| `new Database(path, { allowExtension: true })` | `ffi.load` (`--allow-ffi`) | Checked on file-backed opens; also enforced on `enableLoadExtension(true)` and `loadExtension()`. |
| `db.enableLoadExtension(true)` / `db.loadExtension(...)` | `ffi.load` (`--allow-ffi`) | `enableLoadExtension(false)` requires no grant. |
| `backup(sourceDb, targetPath)` | `fs.write` on `targetPath` | `file:` URIs **MUST** be rejected with `ERR_ACCESS_DENIED`. |

---

## 8. Deliberate Divergences from Node.js

1. **No GC finalizers:** QuickJS does not run deterministic GC finalizers; unclosed `Database`/`Statement`/`Session` handles remain open until `close()`, `[Symbol.dispose]()`, or isolate shutdown (`SqliteState::shutdown`).
2. **Isolate-thread `backup()`:** Pages are copied in synchronous batches separated by `setImmediate` rather than on a worker thread pool; target must be a filesystem path (not a `Database` instance).
3. **No `diagnostics_channel` tracing:** `'sqlite.db.query'` trace events are not emitted.
4. **Explicit `enableLoadExtension(true)` required:** Unlike Node.js (where `{ allowExtension: true }` enables loading immediately), `onde` starts with `extension_enabled = false` and requires calling `db.enableLoadExtension(true)` before `db.loadExtension()`.
5. **Non-resizable `deserialize()`:** `sqlite3_deserialize` is invoked with `flags = 0` (without `SQLITE_DESERIALIZE_RESIZEABLE`).
6. **Error codes:** `ERR_SQLITE_ERROR` carries primary `errcode` and `errstr` (`sqlite3_errcode` / `sqlite3_errstr`); state/argument errors use `ERR_INVALID_STATE`, `ERR_INVALID_ARG_TYPE`, `ERR_INVALID_ARG_VALUE`, `ERR_OUT_OF_RANGE`, `ERR_LOAD_SQLITE_EXTENSION`, and `ERR_ACCESS_DENIED`.

---

## 9. Verification & Conformance

| Suite | Command | Coverage |
| --- | --- | --- |
| Rust unit & integration tests | `cargo test -p ln-sqlite` (`tests/core.rs`, `tests/features.rs`) | Connections, statements, types, bindings, limits, serialize/deserialize, backup, UDFs, aggregates, authorizer, sessions, vtab, extensions |
| Node-recorded conformance corpus | `./test/conformance/run.sh sqlite` (`test/conformance/sqlite/sqlite01..sqlite13`) | 13 cases pinned against Node v26.12.1 oracle |
| JS surface & edge-case tests | `onde test/js/lib/sqlite.test.js` | Validation, error codes, class shapes, aliases, documented divergences |
| Feature-flag off check | `cargo build -p ln-cli --no-default-features` | Confirms `node:sqlite` absence and clear missing-feature diagnostic |
