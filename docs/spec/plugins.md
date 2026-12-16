# Plugin System Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0012](../adr/0012-plugins.md), [plugins-plan.md](../plans/plugins-plan.md), [`onde:plugin` Reference](../reference/onde/plugin.md), [Tuckbox Guide](../guides/tuckbox.md), [Tuckbox Plan](../plans/tuckbox-plan.md)

---

## 1. Scope & Terminology

This specification normatively defines the `onde` plugin packaging format, manifest and lockfile schemas, `tuckbox plugin` lifecycle commands, runtime module resolution rules, `onde:plugin` introspection API, compiled-app staging (`ondec`), and permission gates.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as described in RFC 2119.

- **Zero-Loader Architecture:** `onde` has no native plugin loader and no C/Rust host ABI. Plugins are ordinary JavaScript packages (`package.json` + JS glue) that load optional native shared libraries through `onde:ffi` (`dlopen`) or WebAssembly modules.
- **Plugin ID (`<id>`):** An npm-style package identifier, either unscoped (`<name>`) or vendor-scoped (`@<scope>/<name>`), matching `^[a-z0-9][a-z0-9._-]*$` per segment, with total length `1..=214`, no `..`, no `\`, and no subpath.
- **Plugin Root:** A directory containing unpacked `<id>/` plugin subdirectories.
- **Active Copy:** For a given `<id>`, the first matching directory across the ordered plugin roots. Subsequent copies in lower-precedence roots are **shadowed**.
- **Managed Plugin:** A plugin recorded in `onde.plugins.lock`; distinguished from **hand-vendored** directories placed directly under `plugins/`.

---

## 2. Archive Format (`onde-plugin/1` `.tar.zst`)

A packaged plugin **MUST** be a POSIX `ustar` tar stream compressed with Zstandard (`.tar.zst`).

### 2.1 Packing Rules (`tuckbox plugin pack`)

When creating an archive from a source directory (`tuckbox/src/lib/plugin-store.ts`, `tuckbox/src/lib/tar.ts`):

1. Directory traversal **MUST** skip `.git` and `node_modules` directories and `.DS_Store` files.
2. Symbolic links **MUST** be rejected with `TarError` code `ETARUNSAFE`.
3. Only regular files are archived. Paths **MUST** be relative POSIX paths (`/`-separated, no leading `/` or `./`, no empty/`.`/`..` segments, no NUL bytes).
4. File entries **MUST** be sorted lexicographically by POSIX path with `mtime = 0`, `uid = 0`, `gid = 0`, and normalized Unix mode (`0o755` if any execute bit `0o111` is set; otherwise `0o644`) so identical source trees produce byte-identical archives.
5. Paths that do not fit POSIX `ustar` `name` (≤ 100 UTF-8 bytes) plus `prefix` (≤ 155 UTF-8 bytes) **MUST** emit a PAX `x` extended header carrying `path`.
6. Archives **MUST** terminate with two 512-byte zero blocks and be compressed with Zstandard at level `1..=22` (default `3`, via `onde:zstd` under `onde` or `node:zlib` `zstdCompressSync` under Node ≥ 22.15).
7. The default output filename **MUST** be `<safe-name>-<version>-<target>.tar.zst`, where `<safe-name>` strips a leading `@` and replaces `/` with `-`.

### 2.2 Unpacking & Safety Rules

When reading an archive (`tuckbox/src/lib/tar.ts`, `tuckbox/src/lib/plugin-store.ts`):

1. Zstandard decompression **MUST** enforce a default output cap of `256 MiB` (`268,435,456` bytes) to prevent decompression bombs; decompression errors raise `ERR_PLUGIN_INTEGRITY`.
2. A single leading `package/` component (if present) is stripped during path normalization.
3. Absolute paths, `..` segments, empty normalized non-directory paths, and unsupported tar typeflags **MUST** fail with `ETARUNSAFE`.
4. Symlink (`'2'`) and hardlink (`'1'`) entries **MUST** be rejected with `ETARUNSAFE`.
5. Duplicate file paths **MUST** be rejected with `ETARBALL`; truncated headers, payloads, or block padding **MUST** fail with `ETRUNCATED`.
6. Extracted file permissions **MUST** be clamped to `0o755` (if `mode & 0o111 !== 0`) or `0o644`.

---

## 3. Manifest & Lockfile Schemas

### 3.1 `onde.plugin.json` (`onde-plugin/1`)

Every packaged archive **MUST** contain both `onde.plugin.json` and `package.json` at the archive root (`tuckbox/src/lib/plugin-manifest.ts`). Hand-vendored plugins at runtime **MAY** omit `onde.plugin.json`.

```json
{
  "format": "onde-plugin/1",
  "name": "@acme/geo",
  "version": "1.2.0",
  "target": "aarch64-apple-darwin",
  "engines": { "onde": ">=0.1.0" },
  "artifacts": {
    "native": { "dylib": "lib/libgeo.dylib" },
    "wasm": { "module": "wasm/geo.wasm" }
  }
}
```

| Field | Required | Validation Rule | Failure Code |
| --- | --- | --- | --- |
| `format` | Yes | Exact string `"onde-plugin/1"` | `ERR_PLUGIN_FORMAT` |
| `name` | Yes | Valid plugin ID; **MUST** equal `package.json#name` | `ERR_PLUGIN_MANIFEST` |
| `version` | Yes | Valid SemVer string; **MUST** equal `package.json#version` | `ERR_PLUGIN_MANIFEST` |
| `target` | Yes | One of the 8 SDK Rust target triples or `"any"` | `ERR_PLUGIN_TARGET` |
| `engines.onde` | No | Valid SemVer range string; enforced against running `onde` version unless `--ignore-engines` | `ERR_PLUGIN_MANIFEST` / `ERR_PLUGIN_ENGINE` |
| `artifacts.native.dylib` | No | Safe relative path present in archive file list | `ERR_PLUGIN_MANIFEST` |
| `artifacts.wasm.module` | No | Safe relative path present in archive file list | `ERR_PLUGIN_MANIFEST` |

**Recognized SDK Target Triples (8):** `aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-unknown-linux-gnu`, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-musl`, `x86_64-unknown-linux-musl`, `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`.

**Native Binary Guard:** When `target` is `"any"`, `artifacts.native` **MUST NOT** be declared and the archive **MUST NOT** contain any file ending in `.dylib`, `.dll`, `.so`, or `.so.<digits>(.<digits>)*` (case-insensitive); violation **MUST** fail with `ERR_PLUGIN_TARGET`. During installation, a non-`"any"` `target` **MUST** match the host target (or `--target` override) or fail with `ERR_PLUGIN_TARGET`.

### 3.2 `onde.plugins.json` (`onde-plugin-set/1`)

Project-level trust declaration committed to version control (`tuckbox/src/lib/plugin-lock.ts`):

```json
{
  "format": "onde-plugin-set/1",
  "plugins": {
    "@acme/geo": { "source": "./dist/acme-geo-1.2.0-aarch64-apple-darwin.tar.zst" }
  }
}
```

- `format` **MUST** be `"onde-plugin-set/1"` (`ERR_PLUGIN_FORMAT`).
- `plugins` **MUST** be an object mapping valid plugin IDs to `{ "source": "<non-empty path>" }` (`ERR_PLUGIN_MANIFEST`).
- Serialization **MUST** sort plugin ID keys lexicographically and write atomically via temporary file + `renameSync`.

### 3.3 `onde.plugins.lock` (`onde-plugin-lock/1`)

Generated integrity and ownership lockfile (`tuckbox/src/lib/plugin-lock.ts`):

```json
{
  "format": "onde-plugin-lock/1",
  "plugins": [
    {
      "id": "@acme/geo",
      "version": "1.2.0",
      "target": "aarch64-apple-darwin",
      "dir": "plugins/@acme/geo",
      "source": "./dist/acme-geo-1.2.0-aarch64-apple-darwin.tar.zst",
      "size": 12345,
      "sha256": "<64-char lowercase hex archive sha256>",
      "files": {
        "index.js": "<64-char lowercase hex file sha256>",
        "onde.plugin.json": "<64-char lowercase hex file sha256>"
      }
    }
  ]
}
```

- `format` **MUST** be `"onde-plugin-lock/1"` (`ERR_PLUGIN_FORMAT`).
- `plugins` **MUST** be sorted lexicographically by `id`, and each entry's `files` map **MUST** have keys sorted lexicographically.
- Unpacked archives are cached content-addressed under `.tuckbox/store/plugins/<sha256>/` (staged atomically via `.tmp-` + rename) and **copied** (never hardlinked) into `<project>/plugins/<id>/` so in-place edits or code-signing cannot mutate the store. After a successful install, only the active fingerprint for each plugin ID MUST remain in the store; superseded versions and same-version rebuilds are deleted.
- Re-adding a plugin at the same version with the same archive SHA-256 MUST be skipped. The same version with a different fingerprint MUST emit a warning and replace the old copy. Installing a newer version MUST replace the old copy and remove its prior store entry.

---

## 4. `tuckbox plugin` CLI Commands

`tuckbox` (`tuckbox/src/cli.ts`, `tuckbox/src/plugin-commands.ts`) provides seven plugin subcommands. Exit codes: `0` success, `1` operational/drift failure, `2` usage error.

| Command | Options | Semantics |
| --- | --- | --- |
| `tuckbox plugin pack [dir]` | `-o`/`--out <file>`, `--level <1-22>` | Validate `onde.plugin.json` + `package.json` (ignoring host target and `engines.onde`), write deterministic `.tar.zst`. Defaults `dir` to `.`. |
| `tuckbox plugin add <archive>...` | `--target <triple>`, `--ignore-engines` | Unpack and materialize each archive into `plugins/<id>/`, update `onde.plugins.json` (normalizing in-project paths to `./...`) and `onde.plugins.lock`. Warns to stderr if a built-in plugin shadows `<id>`. |
| `tuckbox plugin install` | `--target <triple>`, `--ignore-engines` | Materialize all plugins declared in `onde.plugins.json`, verify archive manifest `name` matches declared key, and rewrite `onde.plugins.lock`. |
| `tuckbox plugin ci` | `--target <triple>`, `--ignore-engines` | Require both `onde.plugins.json` and `onde.plugins.lock`; fail with `ERR_PLUGIN_LOCK_MISMATCH` if IDs or `source` paths disagree; verify archive `sha256` before decompression (`ERR_PLUGIN_INTEGRITY`), materialize, and re-verify every file against `files` (`ERR_PLUGIN_INTEGRITY`). |
| `tuckbox plugin verify` | — | Compute SHA-256 of every file under each locked `entry.dir`; report `missing`, `modified`, and `unexpected` files (including non-regular files replacing tracked files). Exits `1` if any plugin drifted. |
| `tuckbox plugin remove <id>...` | — | Delete managed `plugins/<id>/` (and empty `@scope/` parent) and remove from `onde.plugins.json` + `onde.plugins.lock`. **MUST** fail with `ERR_PLUGIN_UNOWNED` if `<id>` is absent from `onde.plugins.lock` so hand-vendored plugins are preserved. |
| `tuckbox plugin ls` | — | List locked plugins (`[ok]`/`[drifted]`), hand-vendored directories in `plugins/` (`[vendored]`), and (when running under `onde`) built-in plugins from `onde:plugin.list()` (`[built-in]`), marking shadowed project entries `[shadowed]`. |

---

## 5. Runtime Plugin Resolution

### 5.1 Ordered Plugin Roots

At isolate startup (`crates/ln-runtime/src/lib.rs`, `crates/ln-modules/src/resolve.rs#default_plugin_roots`), plugin roots are assembled once, normalized lexically, deduplicated preserving first occurrence, and frozen for the isolate's lifetime in strict precedence order:

| Priority | Source | `builtin` | Notes |
| --- | --- | --- | --- |
| 1 | `ONDE_PLUGIN_PATH` | `false` | OS path-list (`:` Unix, `;` Windows); empty segments skipped; relative entries resolved against `plugin_start`. |
| 2 | `<exe-dir>/onde-plugins` | `true` | Derived from `std::env::current_exe().parent()`. |
| 3 | `<exe-dir>/../Resources/onde-plugins` | `true` | Added when `<exe-dir>` basename is `"MacOS"` (macOS `.app` bundle layout). |
| 4 | Project root(s) | `false` | `Config::plugin_roots` if provided; otherwise `<project>/plugins` where `<project>` is the nearest ancestor of `plugin_start` containing `onde.plugins.json` or `package.json` (falling back to `<plugin_start>/plugins`). |

`plugin_start` is the parent directory of `argv[1]` (if `argv[1]` is an existing file), `argv[1]` itself (if an existing directory), or `cwd`. Per-specifier resolution **MUST NOT** perform upward directory walks across project boundaries.

### 5.2 Specifier Resolution Rules

There is no `requirePlugin` helper; plugins are loaded through standard CJS `require()` and ESM `import`:

1. **Explicit `onde:plugin/<id>`:**
   - `<id>` **MUST** pass `is_valid_plugin_id`; subpaths or invalid IDs **MUST** fail with `ERR_INVALID_MODULE_SPECIFIER`.
   - Searches plugin roots in priority order. The first root where `<root>/<id>` is a directory wins and resolves entry `"."` through standard `package.json` rules (`exports`, `main`, or `index.{js,json,cjs,mjs,node}`).
   - If no root contains `<id>`, **MUST** fail with `ERR_MODULE_NOT_FOUND` (for both CJS and ESM) listing the searched roots.
   - `require.resolve.paths("onde:plugin/<id>")` returns the array of configured plugin root directory strings.
2. **Bare & Scoped Fallback (`<name>` or `@<scope>/<name>`):**
   - Applies only after `node:`/`onde:` builtins and `node_modules` upward search fail, and only when the specifier has **no subpath** (`subpath == "."`) and at least one plugin root is configured.
   - **Scoped (`@<scope>/<name>`):** Direct lookup of `<root>/@<scope>/<name>` in root precedence order; first match wins.
   - **Unscoped short name (`<name>`):** Collects all distinct active plugin IDs across all roots matching either `<root>/<name>` or `<root>/@<any-scope>/<name>` (first root wins per full ID).
     - `0` matches: falls through to standard `MODULE_NOT_FOUND` (CJS) / `ERR_MODULE_NOT_FOUND` (ESM).
     - `1` match: resolves that plugin's `"."` entry.
     - `2+` matches: **MUST** fail with `ERR_AMBIGUOUS_PLUGIN` listing all matching IDs sorted lexicographically.
3. **Compiled Payloads (`ondec`):**
   - When JS glue is bundled into a compiled binary, `ondec` validates `onde.plugin.json` (`format`, `name`, `target`, relative artifact paths) at build time and stages `onde.plugin.json` plus declared `artifacts.native.dylib` / `artifacts.wasm.module` under `<out>/onde-plugins/<id>/` (zero `.js` files on disk).
   - When plugin JS is left external, `resolve_in_payload` (`crates/ln-runtime/src/modules.rs`) delegates `onde:plugin/<id>` and unresolved bare/scoped specifiers to `Resolver::resolve_plugin_only` against the runtime plugin roots.

---

## 6. `onde:plugin` Introspection API

`onde:plugin` (`js/lib/plugin.js`) is an always-compiled `onde:` extension module (not reachable as `plugin` or `node:plugin`, and not listed in `module.builtinModules`). It consumes boot-frozen `{ target, roots }` from `__ln_host.pluginMeta()` (`crates/ln-runtime/src/host/mod.rs`), never calls `dlopen`, and never evaluates plugin JS.

| Export | Signature | Behavior |
| --- | --- | --- |
| `roots()` | `() => readonly { dir: string, builtin: boolean, error: string \| null }[]` | Frozen array of configured roots. `error` is `null` if readable or `ENOENT`, else error code/message (e.g. `"ERR_ACCESS_DENIED"`). Never throws. |
| `list()` | `() => { id, dir, manifest, active, usable, reason, builtin }[]` | Scans readable roots in order, ignoring dot-prefixed entries; returns frozen records. `manifest` is parsed `onde.plugin.json` or `null` if absent. |
| `manifest(id)` | `(id: string) => object \| null` | Returns `manifest` of the active copy of `id`. Throws `ERR_INVALID_ARG_TYPE` for non-string/empty `id`, `ERR_PLUGIN_NOT_FOUND` if absent. |
| `resolve(id)` | `(id: string) => string` | Returns absolute directory path of the active copy of `id`. Throws `ERR_INVALID_ARG_TYPE` or `ERR_PLUGIN_NOT_FOUND`. |

**`usable` and `reason` precedence in `list()`:**

1. `unreadable` — directory/manifest `lstat`/`readFile`/`JSON.parse` failed (`usable: false`).
2. `shadowed` — `!active`, an earlier root already claimed `id` (`usable: false`).
3. `target` — `manifest.target` is a string other than `"any"` and differs from `HOST_TARGET` (`usable: false`).
4. `engine` — `manifest.engines.onde` is a string not satisfied by `ONDE_VERSION` (`usable: false`).
5. Otherwise `usable: true, reason: null`.

---

## 7. Security & Permissions

- **Filesystem Introspection:** All `onde:plugin` reads go through ordinary `node:fs` calls gated by `fs.read` (`--allow-fs-read`) under `--permission`. Denied roots are surfaced via `roots()[i].error === "ERR_ACCESS_DENIED"` and skipped by `list()` without throwing.
- **Module Loading:** Loading a plugin's JS entry via `onde:plugin/<id>` or fallback passes through the standard module loader and `fs.read` policy.
- **Native Execution:** Loading a plugin's native shared library via `onde:ffi` (`dlopen`) **MUST** be gated by `ffi.load` (`--allow-ffi`), throwing `ERR_ACCESS_DENIED` (`capability: "ffi.load"`) when denied.
- **Archive & Store Isolation:** Packing and unpacking reject symlinks, hardlinks, absolute paths, and `..` traversal; decompression is bounded by `maxOutputLength` (`256 MiB`); materialization copies files out of `.tuckbox/store/plugins/<sha256>/` to prevent store mutation.

---

## 8. Verification & Conformance

| Suite | Command | Coverage |
| --- | --- | --- |
| Resolver unit & integration tests | `cargo test -p ln-modules` | `plugin_introspection_and_scoped_id_resolution`, `plugin_root_precedence_and_errors`, `bare_specifier_falls_back_to_plugins_and_detects_ambiguity` |
| `ondec` staging unit tests | `cargo test -p ondec plugins` | Binary-only staging, target mismatch rejection, short-name ambiguity |
| `onde:plugin` stdlib tests | `onde test/js/lib/plugin.test.js` | `roots()`, `list()`, `manifest()`, `resolve()`, shadowing, `target`/`engine` reasons, CJS+ESM, `--permission` |
| `tuckbox plugin` dual-runtime tests | `cd tuckbox && pnpm test` (`test/plugin-manifest.test.js`, `test/plugin-pack.test.js`, `test/plugin-lifecycle.test.js`) | Manifest validation, deterministic packing, tar safety, `add`/`install`/`ci`/`verify`/`remove`/`ls` under Node and `onde` |
| End-to-end plugin suite | `./test/plugins/run.sh` | Real C & Rust `cdylib` + `target:"any"` fixtures, pack/add/verify, CJS+ESM load, fallback + `ERR_AMBIGUOUS_PLUGIN`, no upward walk, `--permission`/`--allow-ffi`, tamper + `ci` repair, hand-vendored protection |
