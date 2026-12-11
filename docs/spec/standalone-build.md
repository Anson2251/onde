# Standalone Build Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [Standalone Build Guide](../guides/standalone-build.md), [Design Record](../plans/standalone-build-plan.md), [ADR-0012 Plugins](../adr/0012-plugins.md), [ADR-0015 LZ4 Stdlib Bytecode](../adr/0015-lz4-stdlib-bytecode.md), [Runtime Core Specification](runtime-core.md)

## 1. Scope & Terminology

This specification normatively defines the standalone compilation and bundling toolchain (`ondec`), the binary payload and snapshot container formats (`ln-payload`), the engine ABI identity stamp (`ln-abi`), the C static-library embedding interface (`ln-embed`), SDK packaging (`Makefile` / `scripts/build-sdk.sh`), and compiled-mode runtime execution invariants (`ln-runtime`).

The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as described in RFC 2119.

| Term | Definition |
| --- | --- |
| **Payload** | A flat, read-only, sorted binary image (`ONDEPAY\0`) mapping POSIX module keys to QuickJS ESM bytecode or source. |
| **Compiled Mode** | Execution of an `Isolate` with `Config.payload = Some(PayloadBytes)` via `onde_main_payload`; user modules resolve from the payload rather than `node_modules`. |
| **SDK Cell** | A per-target directory holding `onde.h` and the target static archive (`libonde-<tuple>.a` or `onde-<tuple>.lib`). |
| **ABI Stamp** | ASCII engine identity marker (`ONDE-ABI:1;...;`) embedded in `ln-engine` and `libonde.a` `.rodata` to prove bytecode compatibility before `JS_ReadObject`. |
| **Binary-Only Staging** | Plugin packaging mode (`--bundle-plugins`) that bundles plugin JS glue into the executable payload and stages only `onde.plugin.json` plus declared `.dylib`/`.so`/`.dll`/`.wasm` artifacts on disk. |

## 2. `ondec` CLI Commands & Flags

`ondec` raises `RUST_MIN_STACK` to `16 MiB` (unless already set) at process startup to accommodate deep AST analysis in debug builds. Exit codes **MUST** be `0` (success / `--help` / `--version`), `1` (build, bundling, toolchain, SDK, or signing error), or `2` (CLI usage error).

### 2.1 Subcommands

| Command | Purpose |
| --- | --- |
| `ondec build <ENTRY> [FLAGS]` | Bundle `<ENTRY>`, compile to bytecode, encode `ONDEPAY\0`, and link with `libonde` (or pack via `--packager wrappe`). |
| `ondec bundle <ENTRY> [FLAGS]` | Build a linked executable and package it with staged plugins and assets as a portable directory (`dir`), `.zip` archive (`zip`), or macOS `.app` bundle (`app`). |
| `ondec sdk list [--target <TUPLE>]` | List all 8 v1 target cells and their cache status. |
| `ondec sdk install [--target <TUPLE>] [--version <VER>] [--base-url <URL>]` | Download, verify, and cache the SDK for `<TUPLE>`. |
| `ondec sdk path [--target <TUPLE>] [--version <VER>]` | Print the cache directory `<cache>/<version>/<tuple>`. |
| `ondec sdk verify [--target <TUPLE>] [--sdk <DIR>] [--version <VER>]` | Verify an SDK directory's files and ABI stamp against this `ondec`'s engine and print archive SHA-256. |

### 2.2 Shared Build Flags (`build` and `bundle`)

| Flag | Default | Normative Behavior |
| --- | --- | --- |
| `--target <TUPLE>` | host tuple | Target Rust triple; must be a supported 64-bit little-endian cell (§5.1). |
| `--entry <FILE>` | — | Additional entry point (repeatable); automatically enables code splitting. |
| `--outbase <DIR>` | auto | Project root for payload keys and plugin discovery (default: nearest ancestor with `package.json` or `onde.plugins.json`, else entry directory). |
| `--externals <SPEC,…>` | — | Comma-separated module specifiers left unresolved by rolldown. |
| `--splitting`, `--minify`, `--sourcemap` | `false` | Emit dynamic-import chunks under `chunks/`; minify JS; write `.map` files under `<exe>.maps/`. |
| `--no-bytecode` | `false` | Store ESM UTF-8 source (`Kind::Source`) instead of QuickJS bytecode (`Kind::Bytecode`). |
| `--strip-source` | `false` | Strip source text from compiled bytecode (`JS_WRITE_OBJ_STRIP_SOURCE`). |
| `--plugin <ID_OR_DIR>` | — | Include a plugin by installed ID or directory path (repeatable). |
| `--no-plugins` | `false` | Disable auto-discovery of `<project_root>/onde.plugins.json`. |
| `--sdk <DIR>`, `--sdk-version <VER>`, `--no-fetch`, `--sdk-base-url <URL>` | cached, crate version, fetch on | SDK resolution controls (§5.2). |
| `--compress [CODEC[:LEVEL]]`, `--no-compress` | `none` | Payload compression: `none`, `zlib[:1..=9]` (default `6`), `zstd[:1..=22]` (default `9`), or `lz4` (level `0` only). Bare `--compress` selects `zstd:9`. |
| `--cc <CMD>`, `--cc-family <gcc\|clang\|zig\|msvc>`, `--sysroot <DIR>` | cell default | C compiler driver, flag policy, and cross sysroot (§5.3). |
| `--cflags <FLAGS...>`, `--ldflags <FLAGS...>` | — | Verbatim compiler/linker flags (`allow_hyphen_values = true`). |
| `--embed <array\|section>` | `array` | Payload placement in generated C/object (§3.2). |
| `--strip`, `--no-strip` | `--strip` | Run `strip <output>` after linking. |
| `--sign <SPEC>` | `none` | Signing spec: `none`, `codesign:<identity>`, `signtool:<cert>`, or `@<template>` (§5.4). |
| `--print-command`, `--keep-temp`, `-v/--verbose` | `false` | Dry-run command printing; retain temp build directory; step-by-step stderr logging. |

### 2.3 Command-Specific Flags

| Command | Flag | Default | Normative Behavior |
| --- | --- | --- | --- |
| `build` | `-o, --out <FILE>` | entry stem (+ `.exe` on MSVC) | Output executable path. |
| `build` | `--bundle-plugins` | `false` | Enable plugin discovery, inline plugin JS glue, and stage binary-only artifacts into `<out-dir>/onde-plugins/`. |
| `build` | `--packager <link\|wrappe>` | `link` | Packaging backend (`wrappe` skips C toolchain and bytecode compilation). |
| `build` | `--runtime <PATH>`, `--wrappe <PATH>`, `--asset <PATH>`, `--unpack-target <temp\|local\|cwd>` | auto, `wrappe`, —, `temp` | Options specific to `--packager wrappe`. |
| `bundle` | `-o, --out <PATH>` | `<name>-bundle` / `<name>.zip` / `<name>.app` | Output directory, `.zip`, or `.app` path. |
| `bundle` | `--format <dir\|zip\|app>` | inferred from `-o` suffix, else `dir` | Explicit bundle format; `app` **MUST** fail on non-Darwin targets. |
| `bundle` | `--name <NAME>` | `-o` stem or entry stem | Executable and display name inside the bundle. |
| `bundle` | `--bundle-id <ID>`, `--bundle-version <VER>` | `com.onde.<slug>`, `0.1.0` | macOS `Info.plist` `CFBundleIdentifier` and version fields. |
| `bundle` | `--asset <PATH>` | — | Repeatable file or directory copied beside the executable (or into `Contents/Resources/` for `app`). |
| `bundle` | `--bundle-plugins`, `--no-bundle-plugins` | `--bundle-plugins` | Bundle plugin JS glue (default) or stage full plugin directories on disk. |

## 3. Build Pipeline, Frontend & Embedding Modes

### 3.1 Linked Pipeline Order

`build_cmd::build_executable` **MUST** execute stages strictly in order so errors fail before writing output:
1. Resolve `Target` and `Toolchain` (fail fast if cross-compiler is missing).
2. Bundle entries in-process with `rolldown` (`OutputFormat::Esm`, `Platform::Node`, `entry_filenames = "[name].js"`, `chunk_filenames = "chunks/[name]-[hash].js"`). `ONDE_BUILTINS` (`onde:ffi`, `onde:loop`, `onde:lz4`, `onde:plugin`, `onde:zstd`) and user `--externals` **MUST** remain external. Non-JavaScript emitted assets **MUST** fail the build (v1 payloads carry modules only). On entry chunks, exact CommonJS main-guard spellings (`[__]require.main === module` and reversed/minified variants) are rewritten to `true` with a warning.
3. Compile each chunk to QuickJS module bytecode via isolated `ln_engine::compile::module` with canonical name `file:///<key>` (unless `--no-bytecode`).
4. Resolve and verify the target SDK archive and ABI stamp.
5. Encode the `ONDEPAY\0` payload via `ln_payload::Builder` and optional compression.
6. Emit generated `app.c` (plus `app.bc` / `payload.s` for `--embed section`) in a temporary directory.
7. Invoke the C compiler once (no shell) to compile and link with `libonde`.
8. Optionally run `strip`, write `<exe>.maps/` if `--sourcemap`, stage plugins, and run signing bottom-up.

### 3.2 Payload Embedding Modes (`--embed`)

- **`array` (default):** Emits `static const unsigned char onde_payload[] = { ... };` (16 bytes/line) in `app.c` and passes `(onde_payload, sizeof onde_payload, argc, argv)` to `onde_main_payload`.
- **`section`:** Supported on Mach-O and ELF only; **MUST** be rejected on MSVC COFF targets.
  - **Mach-O (Darwin):** Passes `-Wl,-sectcreate,__DATA,__onde,<abs-app.bc>` to the linker. Generated `main` locates the payload via `getsectiondata(&_mh_execute_header, "__DATA", "__onde", &size)` and returns exit code `78` if the section is missing or empty.
  - **ELF (Linux):** Generates `payload.s` placing `.incbin "<abs-app.bc>"` in `.section .onde,"a",@progbits` (`.balign 16`) bounded by global `onde_payload_start` / `onde_payload_end` plus `.note.GNU-stack`.

### 3.3 `wrappe` Backend (`--packager wrappe`)

Stages bundled JS chunks at their payload keys, source maps, the target `onde`/`onde.exe` binary (`--runtime` or `onde-<tuple>` beside `ondec`), and `--asset` copies into a temp directory and invokes `wrappe --input <stage> --runner <tuple> --unpack-target <temp|local|cwd> -o <out> <onde> <entry_key>`. Unlike `link`, `wrappe` parses JS source at every start, unpacks to disk, and leaves appended payload bytes outside OS code signatures.

## 4. `ln-payload` Binary Container & ABI Stamp Format

### 4.1 Engine ABI Stamp (`ln-abi`)

The engine identity string has the canonical wire format:

```text
ONDE-ABI:1;qjs=<MAJOR.MINOR.PATCH[-SUFFIX]>;bc=<u32>;endian=<le|be>;atom=<8-hex-fnv1a>;
```

- `format` (`1`) mirrors `ONDE_ABI_VERSION`. `atom` is the 32-bit FNV-1a hash (`offset = 0x811c9dc5`, `prime = 0x01000193`) of `quickjs-atom.h`.
- `Stamp::check` **MUST** reject any difference in `format`, `bc`, `endian`, or `atom`. Differences in `qjs` alone emit a warning (`Stamp::warnings`). Unknown trailing `key=value;` fields are ignored for forward compatibility.

### 4.2 `ONDEPAY\0` Format v1 Layout

All multi-byte integers are **little-endian**. Total uncompressed image size **MUST NOT** exceed `u32::MAX` (4 GiB). There is no alignment padding between sections and no trailing footer/checksum.

```text
+------------------------------------------------------------------+
| Fixed Header (36 bytes, always uncompressed)                     |
+------------------------------------------------------------------+
| Table of Contents (module_count entries, strictly sorted by key) |  <- compressed if
+------------------------------------------------------------------+     FLAG_COMPRESSED
| Module Bodies (concatenated raw bytecode or UTF-8 source bytes)  |     bit 0 is set
+------------------------------------------------------------------+
```

| Offset | Size | Field | Normative Constraint |
| --- | --- | --- | --- |
| `0` | 8 | `magic` | Exact bytes `"ONDEPAY\0"`. |
| `8` | 2 | `format` | `u16 = 1`. |
| `10` | 2 | `flags` | Bit `0`: `FLAG_COMPRESSED (0x0001)`. Bits `1..=2`: codec ID (`0 = zlib`, `1 = zstd`, `2 = lz4`, `3 = invalid`). All other bits **MUST** be `0`. |
| `12` | 1 | `bc_version` | QuickJS `BC_VERSION` (`u8`). |
| `13` | 1 | `endian` | `0 = little-endian`, `1 = big-endian`; values `> 1` **MUST** be rejected. |
| `14` | 2 | `reserved` | **MUST** be `0`. |
| `16` | 4 | `atom_hash` | 32-bit FNV-1a of `quickjs-atom.h`. |
| `20` | 4 | `module_count` | Number of entries; **MUST** be `>= 1`. |
| `24` | 4 | `entry_index` | Zero-based index of entry module in sorted table; **MUST** be `< module_count`. |
| `28` | 4 | `table_offset` | Byte offset of table; **MUST** equal `36` (`HEADER_LEN`). |
| `32` | 4 | `total_len` | Exact byte length of the **uncompressed** image (`>= 36`). |

Each table entry consists of:
- `key_len: u16` (`1..=65535`), followed by `key: [u8; key_len]` (valid UTF-8 POSIX relative path: no `\0`, no `\`, no leading/trailing `/`, no empty, `.`, or `..` segments; strictly ascending lexicographic order across entries).
- `kind: u8` (`1 = Bytecode`, `2 = Source`; any other byte is rejected).
- `flags: u8` (**MUST** be `0`).
- `offset: u32`, `len: u32`: byte range within `[table_end .. total_len]` (`offset.checked_add(len) <= total_len`).

**Compression:** When `FLAG_COMPRESSED` is set, bytes `[0..36]` remain in the clear and bytes `[36..]` are the single compressed stream of uncompressed bytes `[36..total_len]` using RFC 1950 zlib (`0`), RFC 8878 zstd (`1`), or raw LZ4 block (`2`). `Builder::build` sorts entries deterministically and self-verifies the built image by calling `Payload::parse` before returning.

### 4.3 Bootstrap Snapshot Envelope (`ONDESNAP\0`)

`ln_payload::snapshot` defines a companion 25-byte little-endian header for precompiled global-script snapshots (`bootstrap.bc`): `magic "ONDESNAP\0"` (9 B), `format u16 = 1`, `flags u16 = 0`, `bc_version u8`, `endian u8`, `reserved u16 = 0`, `len u32`, `atom u32`, followed by `len` bytes of QuickJS script bytecode.

## 5. SDK, Toolchain, Signing & `libonde` C ABI

### 5.1 Supported Target Matrix

`sdk::CELLS` defines 8 v1 targets (all 64-bit little-endian): `aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-unknown-linux-gnu`, `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-musl`, `x86_64-unknown-linux-musl`, `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`. 32-bit targets (`i686`, `i586`, `armv7`, `thumbv7`), big-endian targets (`s390x`, `powerpc`, `powerpc64`, `sparc`, `sparc64`), and Windows GNU targets **MUST** be rejected.

| Cell Family | Archive Name | Default Compiler Family | Cell Link Flags & Libraries |
| --- | --- | --- | --- |
| Darwin | `libonde-<tuple>.a` | `clang` | `-liconv -lffi` |
| Linux GNU | `libonde-<tuple>.a` | `gcc` | `-lffi -lgcc_s -lutil -lrt -lpthread -lm -ldl -lc` |
| Linux musl | `libonde-<tuple>.a` | `gcc` | `-static` and `-lffi -lc` |
| Windows MSVC | `onde-<tuple>.lib` | `msvc` (`/nologo /MD`) | `advapi32.lib userenv.lib ws2_32.lib ntdll.lib` |

### 5.2 SDK Resolution & Packaging

- Cache path: `$ONDE_SDK_CACHE` -> `$XDG_CACHE_HOME/onde/sdk` -> `$HOME/.cache/onde/sdk` -> `<temp>/onde/sdk`, structured as `<root>/<version>/<tuple>/`.
- On a cache miss (unless `--no-fetch`), `ondec` downloads `onde.h`, the cell archive, and `SHA256SUMS` from `<base_url>/v<version>/` (default `https://github.com/Anson2251/onde/releases/download`, overridable via `--sdk-base-url` or `ONDE_SDK_BASE_URL`) using `curl -fsSL --retry 2`.
- `sdk::verify` scans the archive bytes for `ONDE-ABI:` (`ONDE_ABI_MARKER` baked into `libonde.a` via `#[used] #[no_mangle]`) and checks `engine_stamp_parsed().check(&stamp)`.
- Local SDK production (`make sdk`, `make bundle`, `make sdk-stage`, `scripts/build-sdk.sh`) builds `ln-cli`, `ondec`, and `ln-embed` in **separate** `cargo build --locked --release -p ...` invocations so Cargo feature unification cannot alter `libonde.a`'s feature set, staging `onde`, `ondec`, `onde.h`, `libonde-<tuple>.a`, and `SHA256SUMS` into `dist/sdk/<version>/<tuple>/`.

### 5.3 Toolchain Resolution & Signing

- Compiler resolution order: `--cc` -> `CC_<tuple_with_underscores>` -> (host target only) `$CC` -> `cc` (or `cl` for MSVC). Cross targets without an explicit compiler **MUST** fail rather than falling back to host `cc`. Commands are split with an argv tokenizer (`toolchain::tokenize`) and spawned directly without a shell.
- Signing (`--sign`): `codesign:<identity>` (`codesign --force --sign <id> <path>`, Darwin-only), `signtool:<cert>` (`signtool sign /fd sha256 /f <cert> <path>`, MSVC-only), or `@<template>` (substituting `{path}` in tokenized argv). Signing **MUST** run after stripping in bottom-up order: staged native plugin binaries -> main executable -> outer `.app` bundle.

### 5.4 `libonde` C ABI (`crates/ln-embed/include/onde.h`)

```c
#define ONDE_ABI_VERSION 1
int onde_main_payload(const unsigned char *blob, size_t len, int argc, char **argv);
const char *onde_engine_stamp(void);
const char *onde_version(void);
```

- `blob`/`len` **MUST** remain valid and immutable for the entire duration of `onde_main_payload` (QuickJS reads bytecode in place). A null or empty blob prints an error to stderr and returns `1`.
- `libonde.a` is a Rust `staticlib` compiled with `panic = "abort"` (no unwinding across C FFI; at most one Rust `staticlib` per linked program). Default features enable `zstd-payload`, `zlib-payload`, `node-net`, `node-tls`, `node-crypto`, `node-sqlite`, `node-zlib`, and `ffi`.

## 6. Plugin Bundling, Staging & Bundle Formats

### 6.1 Plugin Discovery & Build-Time Validation

- `ondec bundle` auto-discovers `<project_root>/onde.plugins.json` (`"format": "onde-plugin-set/1"`) unless `--no-plugins` is set, plus explicit `--plugin <id-or-dir>` entries. `ondec build` runs plugin discovery only when `--bundle-plugins` or at least one `--plugin` flag is passed.
- Every discovered plugin **MUST** pass build-time validation (`plugins::validate_plugin`): valid `onde.plugin.json` with `"format": "onde-plugin/1"`, `"name"` matching the plugin ID, `"target"` equal to `"any"` or the exact build target tuple, all declared `artifacts.native.dylib` and `artifacts.wasm.module` paths staying strictly inside the plugin directory (no `..` / root / prefix) and existing as files, and a resolvable JS entry point.

### 6.2 JS Glue Bundling vs External Staging

- **`--bundle-plugins` (default ON for `bundle`, OFF for `build`):** `OndePluginResolver` resolves `onde:plugin/<id>` directly (never consulting `node_modules`) and bare/scoped plugin specifiers (consulting `node_modules` first; rejecting ambiguous short names) to the plugin's JS entry so rolldown inlines its JS glue into the payload. `plugins::stage_plugins(..., binary_only = true)` copies **only** `onde.plugin.json` plus declared `native.dylib` and `wasm.module` files into `<runtime_dir>/onde-plugins/<id>/` (zero `.js` files on disk).
- **`--no-bundle-plugins`:** Matched plugin specifiers are marked external in rolldown, and `stage_plugins(..., binary_only = false)` recursively copies the full plugin directory (excluding `.build`, `.git`, `.DS_Store`) into `<runtime_dir>/onde-plugins/<id>/`.

### 6.3 Bundle Formats & External Assets (`ondec bundle`)

| Format | Layout | Notes |
| --- | --- | --- |
| `dir` | `<out>/<exe>`, `<out>/onde-plugins/<id>/`, `<out>/<assets>` | Cleans stale `<out>/onde-plugins/` before staging. |
| `zip` | `<app_name>/<exe>`, `<app_name>/onde-plugins/<id>/`, `<app_name>/<assets>` | Deterministic ZIP (DEFLATE or Store, CRC32, UTF-8 flag `0x0800`, mtime `0`, Unix mode `(0o100000 \| mode) << 16`, 4 GiB / 65535 entry limits). |
| `app` (macOS only) | `<Out>.app/Contents/Info.plist`, `Contents/MacOS/<exe>`, `Contents/Resources/onde-plugins/<id>/`, `Contents/Resources/<assets>` | Generates `Info.plist` (`LSMinimumSystemVersion = 11.0`, `NSHighResolutionCapable = true`); signs plugin dylibs, then `Contents/MacOS/<exe>`, then outer `.app`. |

## 7. Runtime Execution Invariants in Compiled Mode

1. **`process.argv` shape:** `ln_embed::node_argv` formats `process.argv` as `[execPath, execPath, ...userArgs]` (matching Node SEA); `process.execPath` is `argv[0]`.
2. **Pre-execution payload validation:** `Isolate::with_channel` calls `ModuleRuntime::set_payload` before bootstrap or module execution. Compressed payloads are inflated once into a leaked `'static` buffer (`zlib-payload` feature for zlib, `zstd` feature for zstd, always-on `lz4_flex` for lz4) verifying exact `total_len`. `Payload::check_engine` **MUST** succeed before any `JS_ReadObject`; engine mismatches return `Failure::AbiMismatch` (exit `78`), while corrupt/unsupported payloads return `Failure::Payload` (exit `1`).
3. **Compiled-mode module resolution:** `EsmResolver` resolves against `resolve_in_payload` in order: `onde:*` builtins -> `onde:plugin/<id>` (staged plugin roots) -> `node:*` / bare Node builtins -> `ln_payload::resolve_key(base_key, specifier)` checked in payload table -> bare/scoped external plugin fallback (`resolve_plugin_only`) -> `ERR_MODULE_NOT_FOUND`. `node_modules` is never consulted.
4. **Module metadata & names:** Every payload module has canonical name `file:///<key>`, `import.meta.url === "file:///<key>"`, `import.meta.filename === "<key>"`, `import.meta.dirname === ln_payload::dirname("<key>")` (`"."` at root), and `import.meta.main === true` on the entry module only. Bytecode modules verify `declared.name() == canonical` before evaluation.
5. **Staged plugin discovery:** `default_plugin_roots` includes `<exe-dir>/onde-plugins` and, when `<exe-dir>` ends with `MacOS`, `<exe-dir>/../Resources/onde-plugins`, enabling `onde:plugin.resolve(id)` / `manifest(id)` and external plugin loading inside `dir`, `zip`, and `.app` bundles with zero runtime manifest target/hash re-validation.

## 8. Security & Integrity

- **Signed image boundary:** Both `array` and `section` placements embed the payload inside the linked executable so platform signatures (`codesign`, `signtool`) cover all bundled bytecode. `wrappe` appends bytes outside the signed executable and **MUST NOT** be used for notarized macOS distribution.
- **Pre-decode safety:** `ln_payload::Payload::parse` validates magic, format, flags, endianness, sorted keys, and all table/body bounds in O(N) before `JS_ReadObject` ever reads bytecode; `check_engine` prevents cross-engine bytecode deserialization UB.
- **Path confinement:** `validate_key` rejects absolute paths, backslashes, NUL bytes, and `.`/`..` segments; `plugins::validate_relative_file` rejects traversal outside plugin directories.
- **Command safety:** Neither `toolchain` nor `sign` executes through a system shell; arguments are passed directly via `std::process::Command`.

## 9. Verification & Conformance

The following test suites enforce this specification:

```sh
cargo test -p ln-abi -p ln-payload -p ln-embed -p ondec
cargo test -p ln-runtime --test payload --test snapshot
cargo build --release -p ln-embed && cargo test -p ondec --test e2e
./test/standalone/run.sh
make sdk-verify
```
