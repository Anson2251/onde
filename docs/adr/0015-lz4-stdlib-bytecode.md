# ADR-0015: LZ4-compressed bytecode for the embedded stdlib

- Status: **proposed (2026-12-08)**. Builds on the `lz4_flex` integration already landed for
  `ONDE_COMPILE_CACHE`, `ln-payload` (`Codec::Lz4`), and `onde:lz4`.
- Date: 2026-12-08
- Related: [0001 engine baseline](0001-engine-baseline.md),
  [0004 module system](0004-module-system.md), [M7 plan](../m7-plan.md),
  [qjsc research](../research/qjsc.md), [standalone build](../standalone-build.md),
  [roadmap](../roadmap.md)

## 1. Context

In M7 ([m7-plan.md §3.2](../m7-plan.md)), onde compiled `js/bootstrap.js` to QuickJS bytecode at
build time (`bootstrap.bc`) and deliberately left the rest of `js/lib/` as oxc-minified JavaScript
source. The decisive reason was size: uncompressed QuickJS bytecode is roughly **2.7× larger** than
minified JS (measured today in `OUT_DIR/js`: `bootstrap.js` is `17 KiB` minified vs `47 KiB` as
`bootstrap.bc`). Compiling the whole stdlib to raw bytecode would have bloated the binary for
modules most scripts never load.

Two facts have since changed that balance:

1. **The embedded stdlib nearly doubled.** `js/` grew from 41 files (`557 KiB` minified at M7) to
   **67 files (`~965 KiB` minified, `1.48 MB` raw)** after M11 WP1–WP5 (`web-streams-polyfill`
   `71.7 KiB`, `fetch`, `Blob`/`FormData`, `Headers`/`Request`/`Response`), `diagnostics_channel`,
   `onde:loop`, and `onde:lz4`. First-use parse-and-compile costs are now noticeable: loading
   `stream/web` costs `~3.2 ms` and `require("http")` adds `~6.8 ms` over an empty boot.
2. **LZ4 is now unconditionally linked into `ln-runtime`.** `lz4_flex` (pure Rust, MIT, 0
   transitive dependencies) already backs `ONDE_COMPILE_CACHE`, `ondec --compress lz4`, and
   `onde:lz4`, at a total code+data cost of **4.3 KiB** (or **1.1 KiB** decompress-only) under
   onde's release profile (`opt-level = "s"`, `lto = "thin"`, `codegen-units = 1`, `panic = "abort"`).

With LZ4 already paid for, the remaining questions are: should the embedded stdlib move to
precompiled compressed bytecode in release builds, and which codec — LZ4 or zstd level 19 — wins
once both data size and decoder size are on the scale?

## 2. Measurements

Measured on macOS arm64 using onde's `[profile.release]` (`opt-level = "s"`, stripped) against
**699,258 B** of real QuickJS bytecode compiled from six stdlib CJS files (`stream.js`,
`internal/http.js`, `buffer.js` and dependencies):

| Codec | Decoder size delta | Compressed size | Ratio | Compress | Decompress |
| --- | ---: | ---: | ---: | ---: | ---: |
| Raw bytecode | 0 B | 699,258 B | 1.00× | — | — |
| **`lz4_flex` 0.11.7** (pure Rust, 0 deps) | **+1.1 KiB** *(0 B incremental)* | 259,808 B *(37.2%)* | 2.69× | **1.10 ms (637 MB/s)** | **0.16 ms (4,276 MB/s)** |
| `zlib` lvl 6 (`flate2` `rust_backend`) | already in `node-zlib` | 174,812 B *(25.0%)* | 4.00× | 18.33 ms (38 MB/s) | 2.73 ms (256 MB/s) |
| `zstd` lvl 1 (`zstd-sys` 1.5.7, C lib) | +177 KiB | 156,854 B *(22.4%)* | 4.46× | 1.11 ms (633 MB/s) | 0.48 ms (1,473 MB/s) |
| `zstd` lvl 3 | +177 KiB | 139,467 B *(19.9%)* | 5.01× | 1.55 ms (452 MB/s) | 0.47 ms (1,478 MB/s) |
| `zstd` lvl 9 | +177 KiB | 126,437 B *(18.1%)* | 5.53× | 6.77 ms (103 MB/s) | 0.42 ms (1,682 MB/s) |
| `zstd` lvl 19 | +177 KiB | 116,481 B *(16.7%)* | 6.00× | 121.85 ms (6 MB/s) | 0.55 ms (1,273 MB/s) |

Projected across the full 67-file stdlib (`~965 KiB` minified JS, `~1.6 MiB` bytecode with
`strip_source: true`):

- **LZ4 per-file bytecode:** `~620 KiB` data + `0 KiB` extra decoder = **`~620 KiB` net**
  (`~345 KiB` smaller than the current minified JS), ~3 ms build-time compression, ~30 µs average
  per-module decode.
- **zstd lvl 19 per-file bytecode:** `~360–420 KiB` data (per-file framing trims the 6× whole-blob
  ratio on small modules) + **`+177 KiB` C decoder** = **`~540–600 KiB` net**, ~300–400 ms build-time
  compression, 3.4× slower decode, and forces a C compiler / `zstd-sys` into every default and
  `--no-default-features` build.

## 3. Options

| # | Shape | What it buys | What it costs |
| --- | --- | --- | --- |
| A | Keep oxc-minified JS source (status quo) | Simple build; cross-target agnostic | Every `require()` / lazy global pays QuickJS parse+compile; ~965 KiB uncompressed text in the binary |
| B | Uncompressed stdlib bytecode | Skips parse on every `require()` | ~1.5–2.5 MiB binary bloat (rejected in M7 §3.2) |
| C | **LZ4-compressed stdlib bytecode in release builds** | Skips parse on every `require()`; **shrinks** binary by ~300–350 KiB (`strip_source: true`); 4.28 GB/s decode; 0 extra decoder cost; pure Rust, works in `--no-default-features` | Build-time compile of all 67 modules in `build.rs`; host-endian / 64-bit assumption on cross builds (same as `bootstrap.bc`, R12) |
| D | zstd level 19 compressed stdlib bytecode | ~20–80 KiB smaller net binary than C | Pulls a 177 KiB C library (`zstd-sys`) into every build, breaks optional `zstd` feature, 3.4× slower decode, 100× slower `build.rs` compression |

## 4. Decision

**C. Release builds embed every stdlib module (and `bootstrap.bc`) as LZ4-compressed QuickJS
bytecode; debug builds keep minified source as the reference path.**

1. **Build-time compilation (`crates/ln-runtime/build.rs`).**
   - Each embedded JS module under `js/lib/` and `js/vendor/` is wrapped in the exact CJS function
     wrapper `loader.js` uses (`(function(exports, require, module, __filename, __dirname) {\n...\n})`)
     and compiled via `ln_engine::compile::script` with `name = "<onde:<canonical>>"` and
     `strip_source: true`.
   - Each compiled bytecode blob is compressed with `lz4_flex::block::compress` and written with its
     4-byte uncompressed length (or stored alongside its length in the generated table) to
     `OUT_DIR/js/<path>.bc.lz4`.
   - `bootstrap.bc` is likewise LZ4-compressed (`~47 KiB` → `~17 KiB`), keeping `strip_source: false`
     so internal bootstrap diagnostics stay readable.
   - Because QuickJS compiles directly to bytecode with `strip_source: true`, release bytecode builds
     can compile from raw `js/` source directly (preserving original line numbers in stack traces) or
     after minification; raw source keeps stack trace line numbers identical to `js/lib/*.js`.

2. **Runtime loading (`crates/ln-runtime/src/modules.rs` & `js/lib/loader.js`).**
   - `builtin_bytecode(name)` returns `Option<(usize, &'static [u8])>` (`uncompressed_len`, LZ4 block)
     in release builds.
   - On `requireBuiltin(name)`, the loader checks for precompiled bytecode first: Rust decompresses
     into a scratch `Vec<u8>` via `lz4_flex::block::decompress(bytes, uncompressed_len)`, validates
     the snapshot stamp once (shared build stamp), reads the CJS wrapper function via
     `JS_ReadObject`, and invokes it with `(exports, require, module, filename, dirname)`.
   - Debug builds (`cfg!(debug_assertions)`) and non-native cross-compiled targets continue to load
     minified source through the existing `evalCjs` path, preserving the M7 D72 parity discipline
     (debug exercises source, release exercises bytecode; CI runs the conformance corpus against
     both).

3. **Keep `zstd` optional for `ondec` payloads.**
   - `zstd` stays opt-in (`--features zstd` in `ln-runtime`, `--compress zstd` in `ondec`), where a
     single multi-megabyte user bundle amortizes the 177 KiB C decoder cleanly.
   - `lz4_flex` remains the single always-on compression codec for embedded stdlib bytecode,
     `ONDE_COMPILE_CACHE`, `ondec --compress lz4`, and `onde:lz4`.

4. **Observable surface (`strip_source: true`).**
   - Function `.name`, class `.name`, filenames (`<onde:http>`), and stack-trace line numbers are
     preserved by QuickJS bytecode even with `JS_WRITE_OBJ_STRIP_SOURCE`.
   - `Function.prototype.toString()` on stdlib functions returns `[native code]` (matching Node's
     native/primordial behavior more closely than minified source text). `test/js/lib/surface.test.js`
     remains the regression gate.

## 5. Consequences

**Positive.**
- Eliminates QuickJS parse+compile latency on every builtin `require()` and lazy global read
  (`stream/web`, `fetch`, `http`, `fs`, `buffer`, `diagnostics_channel`).
- Reduces shipped release binary size by ~300–350 KiB compared to embedding ~965 KiB of minified JS
  source, with 0 bytes of new decoder code.
- Preserves original `js/lib/*.js` line numbers in stack traces when compiled from unminified source.
- Works identically in `--no-default-features` builds with zero C dependencies.

**Negative / Risks.**
- **`build.rs` compile time:** compiling 67 modules through QuickJS in `build.rs` adds ~100–200 ms
  when `js/` changes (negligible vs Rust compilation, and cached by Cargo when `js/` is unchanged).
- **Cross-compilation (M7 R12):** QuickJS bytecode emitted by `build.rs` matches the host's pointer
  size and endianness. Non-64-bit-LE cross targets must fall back to the minified-source path until a
  target-endian emitter exists; `build.rs` gates bytecode embedding on `CARGO_CFG_TARGET_POINTER_WIDTH == "64"`
  and `CARGO_CFG_TARGET_ENDIAN == "little"`.
- **Two code paths (debug source vs release bytecode):** mitigated by running `./test/conformance/run.sh`,
  `./test/js/run.sh`, and `test/js/lib/surface.test.js` against `target/release/onde` in CI (same
  gate D72 already uses for `bootstrap.bc`).

## 6. Verification criteria (when implemented)

1. `target/release/onde` binary size decreases vs the minified-JS baseline (record exact delta).
2. Cold start (`-e '1+1'`), `require("http")`, `require("stream/web")`, and first `fetch` access
   improve measurably (record median of 25 release runs).
3. `./test/conformance/run.sh`, `./test/js/run.sh`, `test/js/lib/surface.test.js`, `./test/perm/run.sh`,
   and the upstream `guard.txt` sweep pass identically on `target/release/onde`.
4. `cargo check --no-default-features -p ln-cli` stays clean with no C compression dependency.
