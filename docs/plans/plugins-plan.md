# Plugin system implementation plan (M12, ADR-0012 amended)

Implements [ADR-0012](../adr/0012-plugins.md) (amended 2026-12-09): `.tar.zst` plugin packages via
`onde:zstd`, a `tuckbox plugin` local-first installer (keeping `tuckbox`'s npm commands intact), and
the zero-loader runtime plugin resolver + `onde:plugin` introspection module.

Remote catalog / network downloading and `ondec` compiled-app staging are deliberately deferred out
of this plan; everything here is self-contained and testable offline on macOS and Linux.

## 1. Execution order & architecture

```text
WP1: onde:zstd (runtime extension)
       │
       ▼
WP2: tuckbox plugin <pack|add|install|ci|verify|remove|ls>  (local .tar.zst workflow)
       │
       ▼
WP3: ln-modules + onde:plugin  (runtime resolver & introspection)
       │
       ▼
WP4: Fixture plugins (Rust cdylib, C cdylib, target:"any") + E2E tests + docs
```

Key architectural invariants:
- **Zero runtime plugin loader / zero host ABI:** plugins load native libraries through ordinary
  `onde:ffi` (`dlopen`), gated solely by `ffi.load`.
- **Two-file trust & integrity model:** `onde.plugins.json` (human-reviewed declaration) and
  `onde.plugins.lock` (archive sha256 + per-file sha256 map + ownership tracking).
- **Archive format:** POSIX ustar compressed with zstd (`.tar.zst`).
- **Dual-runtime `tuckbox`:** every `tuckbox plugin` test runs under **both** Node (using
  `node:zlib`'s `zstdCompressSync`/`zstdDecompressSync`) and `onde` (using `onde:zstd`), with an
  onde-only test for `onde:plugin.list()` integration.
- **v1 tested targets:** macOS (`aarch64-apple-darwin`, `x86_64-apple-darwin`) and Linux
  (`x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`); all 8 SDK tuples + `"any"` are
  recognized in the validator vocabulary.

---

## 2. Work packages

### WP1 — `onde:zstd` extension module

Mirrors `onde:lz4` (`crates/ln-runtime/src/host/lz4.rs` + `js/lib/lz4.js`), reusing the `zstd`
`0.13` crate already in `Cargo.lock` and `crates/ln-runtime/Cargo.toml`.

1. **Cargo feature plumbing:**
   - `crates/ln-runtime/Cargo.toml`: keep `zstd = ["dep:zstd"]` (optional so `--no-default-features`
     still omits the ~250 KB C zstd library); enable `"zstd"` in `ln-cli`'s `default` features via
     `onde-zstd = ["ln-runtime/zstd"]` (or `zstd = ["ln-runtime/zstd"]`).
   - `crates/ln-modules/src/builtin.rs`: add `"zstd"` to `ONDE_MODULES`.
   - `crates/ln-runtime/src/modules.rs`: add `"onde:zstd"` arm (`bundled_js!("lib/zstd.js")`) gated
     by `#[cfg(feature = "zstd")]`, returning a clear missing-feature error when disabled.
   - `crates/ln-runtime/build.rs`: add `"zstd" => "<onde:zstd>"` for embedded bytecode compilation.
2. **Host binding (`crates/ln-runtime/src/host/zstd.rs`):**
   - Installed under `#[cfg(feature = "zstd")]` as `__ln_host.zstd`:
     - `compress(data, level)`: `zstd::bulk::compress(&data, level)` (default level `3`, range
       `1..=22`; throws `ERR_OUT_OF_RANGE` / `Z_DATA_ERROR`).
     - `decompress(data, maxOutput)`: streaming decode through `zstd::stream::read::Decoder` with a
       strict byte cap (`maxOutput`, default 256 MiB, `0` disables cap) so a zstd decompression bomb
       aborts before allocating unbounded memory (`ERR_BUFFER_TOO_LARGE` / `Z_DATA_ERROR`).
   - Update `test/perm/cases/inventory.js` for the single new `zstd` property on `__ln_host`.
3. **JS surface (`js/lib/zstd.js`):**
   - `compress(input[, { level }]) -> Buffer`
   - `decompress(input[, { maxOutputLength }]) -> Buffer`
   - Accepts `string | Buffer | TypedArray | DataView | ArrayBuffer`; validates inputs with
     `internal/errors` (`ERR_INVALID_ARG_TYPE`, `ERR_OUT_OF_RANGE`, `ERR_BUFFER_TOO_LARGE`,
     `Z_DATA_ERROR`).
4. **Tests & docs:**
   - `test/js/lib/zstd.test.js`: round-trip (empty, UTF-8, binary, large, levels), `maxOutputLength`
     bomb guard, corrupt frames, namespace isolation (`require("zstd")` / `require("node:zstd")`
     fail), `--no-default-features` check.
   - `docs/onde/zstd.md` + update `docs/onde/README.md` and `README.md` feature footprint matrix.

---

### WP2 — `tuckbox plugin` local `.tar.zst` installer

Adds a `tuckbox plugin <subcommand>` family without altering any existing npm commands or
`tuckbox.lock.json`.

#### 2.1 Files to create / modify in `tuckbox/`

| File | Role |
|---|---|
| `tuckbox/src/lib/zstd.ts` | Thin runtime adapter: uses `onde:zstd` when available (`typeof globalThis.__ln_host === "object"`), else `node:zlib` (`zstdCompressSync`/`zstdDecompressSync`) |
| `tuckbox/src/lib/tar.ts` | Add `pack(entries)` deterministic POSIX ustar writer (sorted paths, mode `0o644` / `0o755` preserved for dylibs if needed, mtime `0`, uid/gid `0`, GNU long-name/pax support for long paths) alongside existing `list()` reader |
| `tuckbox/src/lib/plugin-manifest.ts` | Parse & validate `onde.plugin.json` and sibling `package.json`, host target detection (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, etc.), `target` + `"any"` native-binary guard, `engines.onde` semver check |
| `tuckbox/src/lib/plugin-lock.ts` | Read/write/serialize `onde.plugins.json` (`onde-plugin-set/1`) and `onde.plugins.lock` (`onde-plugin-lock/1`) atomically, with deterministic key ordering |
| `tuckbox/src/lib/plugin-store.ts` | Content-addressed `.tuckbox/store/plugins/<sha256>/`, atomic unpack from `.tar.zst` (rejecting symlinks/hardlinks/`..`/absolute paths), per-file sha256 computation, materialization to `plugins/<id>/`, `verify()` drift detection, ownership-checked `remove()` |
| `tuckbox/src/plugin-commands.ts` | Subcommand implementations: `pack`, `add`, `install`, `ci`, `verify`, `remove`, `ls` |
| `tuckbox/src/cli.ts` | Route `tuckbox plugin <subcommand> [args]` |
| `tuckbox/src/types.ts` | Add `PluginManifest`, `PluginSet`, `PluginLock`, `PluginLockEntry` types |

#### 2.2 Manifest validation rules (`onde.plugin.json`)

```jsonc
{
  "format": "onde-plugin/1",
  "name": "@acme/geo",
  "version": "1.2.0",
  "target": "aarch64-apple-darwin", // or "any" when no native binary is bundled
  "engines": { "onde": ">=0.1.0" },
  "artifacts": { "native": { "dylib": "lib/libgeo.dylib" } }
}
```

| Error code | Raised when |
|---|---|
| `ERR_PLUGIN_FORMAT` | `format` missing or `!== "onde-plugin/1"` |
| `ERR_PLUGIN_MANIFEST` | Required field (`name`, `version`, `target`) missing, invalid npm package name, invalid semver, missing sibling `package.json`, or `name`/`version` disagrees with `package.json`; or declared `artifacts.native.dylib` path missing from archive |
| `ERR_PLUGIN_TARGET` | `target` is outside the 8 SDK triples ∪ `{"any"}`; `target === "any"` while `artifacts.native` is declared or archive contains any `.dylib`/`.so`/`.dll`; or native `target !== hostTarget` |
| `ERR_PLUGIN_ENGINE` | `engines.onde` excludes the running runtime version (checked on `onde`; skippable with `--ignore-engines` for cross-packing) |
| `ERR_PLUGIN_INTEGRITY` | Archive sha256 disagrees with `onde.plugins.lock`, or an unpacked file's sha256 disagrees with `lock.files[path]` |
| `ERR_PLUGIN_UNOWNED` | `tuckbox plugin remove <id>` targets a directory in `plugins/` that is not recorded in `onde.plugins.lock` (protects hand-vendored plugins) |

#### 2.3 CLI subcommands (`tuckbox plugin ...`)

| Command | Behaviour |
|---|---|
| `tuckbox plugin pack [dir] [-o <file.tar.zst>] [--level <1-22>]` | Validates `dir/onde.plugin.json` + `dir/package.json` + artifact paths, builds a deterministic `.tar.zst` archive (default `<sanitized-name>-<version>-<target>.tar.zst`), prints path, size, and sha256 |
| `tuckbox plugin add <archive.tar.zst> [--target <triple>]` | Verifies `.tar.zst` integrity, validates manifest (`format`, `name`/`version`, `target`, `engines.onde`), unpacks into `.tuckbox/store/plugins/<sha256>/`, materializes `plugins/<id>/`, computes per-file sha256 map, updates `onde.plugins.json` and `onde.plugins.lock` |
| `tuckbox plugin install` | Ensures every entry in `onde.plugins.json` is installed and locked; updates `onde.plugins.lock` from local `.tar.zst` sources |
| `tuckbox plugin ci` | Strictly replays `onde.plugins.lock` (fails if `onde.plugins.json` disagrees with lock, or archive sha256 mismatches, or source archive is missing from disk/store) |
| `tuckbox plugin verify` | Hashes every file under `plugins/<id>/` against `onde.plugins.lock`'s `files` map; reports modified, missing, or unexpected extra files by exact path and exits 1 on drift |
| `tuckbox plugin remove <id>` | Removes `plugins/<id>/` and deletes the entry from `onde.plugins.json` & `onde.plugins.lock`; refuses with `ERR_PLUGIN_UNOWNED` if the directory is hand-vendored |
| `tuckbox plugin ls` | Prints locked plugins (id, version, target, status: ok / drifted / missing); when running on `onde` and `onde:plugin` is present, merges built-in, vendored, and shadowed entries |

#### 2.4 Tests (dual-runtime under `tuckbox/test/run.js`)
- `plugin-manifest.test.js`: valid manifests (native triple + `"any"`), every error code (`ERR_PLUGIN_FORMAT`, `ERR_PLUGIN_MANIFEST`, `ERR_PLUGIN_TARGET` including `"any"` with `.dylib`/`.so`, `ERR_PLUGIN_ENGINE`).
- `plugin-pack.test.js`: deterministic byte-identical `.tar.zst` packing, round-trip unpack, unsafe path rejection (`..`, absolute, symlinks).
- `plugin-lifecycle.test.js`: `pack` → `add` → `ls` → `verify` (clean) → tamper a file → `verify` (reports exact path) → `ci` (replays clean) → `remove` (deletes managed, refuses hand-vendored).
- Existing npm suites (`semver`, `tar`, `store`, `registry`, `lockfile`, `install`) remain 100% green on both Node and `onde`.

---

### WP3 — Runtime resolver & `onde:plugin` introspection

1. **`crates/ln-modules` (`resolve.rs`, `builtin.rs`):**
   - Add `"plugin"` to `ONDE_MODULES`.
   - Extend `Resolver` with `plugin_roots: Vec<PluginRoot>` (`{ dir: PathBuf, builtin: bool }`):
     1. `ONDE_PLUGIN_PATH` (split on `:` on Unix, `;` on Windows)
     2. `<exe-dir>/onde-plugins/` (`builtin: true`)
     3. `Config::plugin_roots` (defaulting to `[<project>/plugins]`, where `<project>` is the nearest ancestor of the entry point / cwd containing `onde.plugins.json` or `package.json`, walked once at isolate startup)
   - Resolution rule for `onde:plugin/<id>`:
     - Exact `"onde:plugin"` resolves to the introspection builtin (`Resolution::Onde("plugin")`).
     - Valid `<id>` is either `<name>` or `@<scope>/<name>` (no extra path segments; `onde:plugin/@acme/geo/extra` throws `ERR_INVALID_MODULE_SPECIFIER`).
     - Searches `plugin_roots` in order, first existing `<root>/<id>/` wins; **no upward walk**.
     - Resolves `<root>/<id>/package.json` via standard CJS (`exports` `node|require|default` → `main` → `index.js`) or ESM (`exports` `node|import|default` → `main`; directory targets throw `ERR_UNSUPPORTED_DIR_IMPORT`) rules.
     - Missing id throws `ERR_MODULE_NOT_FOUND` listing the tried roots.
     - `require.resolve("onde:plugin/<id>")` returns the glue file path; `require.resolve.paths("onde:plugin/<id>")` returns the root directories.
2. **`crates/ln-runtime` (`lib.rs`, `modules.rs`, `host/mod.rs`):**
   - Add `pub plugin_roots: Option<Vec<PathBuf>>` to `Config` (defaults to auto-discovered project root + built-in + `ONDE_PLUGIN_PATH`).
   - Expose one read-only boot metadata helper on `__ln_host` (e.g. `pluginMeta()` returning `{ target: "<rust-triple>", roots: [{ dir, builtin }, ...] }`, updating `test/perm/cases/inventory.js`).
   - Bundle `js/lib/plugin.js` as `"onde:plugin"`.
3. **`js/lib/plugin.js` (`onde:plugin`):**
   - Pure JS over `fs` + frozen `pluginMeta()` (never calls `dlopen`, never evaluates plugin JS; gated by normal `fs.read` under `--permission`):
     - `roots()` → frozen array of `{ dir, builtin, error }`
     - `list()` → array of `{ id, dir, manifest, active, usable, reason, builtin }` where `reason` ∈ `null | "target" | "engine" | "shadowed" | "unreadable"`
     - `manifest(id)` → parsed `onde.plugin.json` (or throws `ERR_PLUGIN_NOT_FOUND`)
     - `resolve(id)` → absolute directory path of the active plugin (or throws `ERR_PLUGIN_NOT_FOUND`)

---

### WP4 — Fixture plugins, end-to-end tests, & documentation

1. **Three fixture plugins (under `test/plugins/fixtures/`):**
   - **Rust `cdylib`** plugin with glue calling `onde:plugin.resolve(id)` + `onde:ffi`.
   - **Plain C `cdylib`** plugin (compiled with `cc`) proving zero Rust requirement.
   - **`target: "any"` plugin** (pure JS glue calling `onde:ffi` against `ffi.libcName`, no bundled dylib).
2. **End-to-end test suite (`test/plugins/run.sh`):**
   - `tuckbox plugin pack` → `tuckbox plugin add` → `onde` loads via `require("onde:plugin/<id>")` and ESM `import` → `tuckbox plugin verify` → tamper → drift detected → `tuckbox plugin ci` restores → `tuckbox plugin remove`.
   - Manifest-less (Option C) directory loads and appears in `onde:plugin.list()` with `manifest: null`.
   - Precedence: `ONDE_PLUGIN_PATH` > `<exe-dir>/onde-plugins/` > `<project>/plugins/`, with shadowed entries marked `active: false, reason: "shadowed"`.
   - No upward walk (`../plugins/<id>` is not found).
   - Installed-but-unrequired plugin never opens its dylib.
   - `--permission` without `--allow-ffi` blocks `dlopen` with `ERR_ACCESS_DENIED (ffi.load)`; without `--allow-fs-read` on a root, `onde:plugin.list()` reports `error` / `reason: "unreadable"` without throwing.
   - `tuckbox plugin ls` on `onde` merges locked, vendored, built-in, and shadowed plugins.
3. **Documentation:**
   - `docs/onde/zstd.md` and `docs/onde/plugin.md`, linked from `docs/onde/README.md`.
   - Update `docs/compat.md` (next free divergence number), `docs/plans/tuckbox-plan.md`, `docs/adr/0012-plugins.md` (status → `accepted`), and `docs/roadmap.md`.

---

## 3. Verification checklist

- [ ] WP1: `test/js/lib/zstd.test.js` passes; `--no-default-features` check passes; `test/perm/run.sh` passes
- [ ] WP2: `cd tuckbox && pnpm build && pnpm test` passes identically under both `node` and `onde` (all existing npm suites + new plugin suites)
- [ ] WP3: `cargo test --offline -p ln-modules -p ln-runtime -p ln-cli` passes
- [ ] WP4: `./test/plugins/run.sh` passes on macOS/Linux; `make lint` and `cargo deny check licenses bans sources` clean; `./test/conformance/run.sh` 262/262 passes
