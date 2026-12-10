# `onde:` Extension Modules

`onde:` is onde's own builtin extension namespace for capabilities that have no standard `node:`
equivalent.

## Table of contents

| Module | Summary | Feature flag | Permission | Reference |
|---|---|---|---|---|
| [`onde:ffi`](ffi.md) | `dlopen`-based native FFI with typed structs, callbacks, pointers, and safe inference | `ffi` (default on) | `ffi.load` (`--allow-ffi`) | [docs/onde/ffi.md](ffi.md) |
| [`onde:loop`](loop.md) | Event-loop source hooks for integrating native pollable FDs or foreign run loops into onde's reactor | Always included | None | [docs/onde/loop.md](loop.md) |
| [`onde:lz4`](lz4.md) | Fast synchronous LZ4 block compression and decompression (size-prepended and raw block) | Always included | None | [docs/onde/lz4.md](lz4.md) |
| [`onde:plugin`](plugin.md) | Plugin introspection (`roots`, `list`, `manifest`, `resolve`) and `onde:plugin/<id>` resolution | Always included | `fs.read` (introspection); `ffi.load` for native glue | [docs/onde/plugin.md](plugin.md) |
| [`onde:zstd`](zstd.md) | Synchronous Zstandard (zstd) frame compression and decompression with output cap | `zstd` (default on) | None | [docs/onde/zstd.md](zstd.md) |

## Namespace rules

- **Explicit prefix required:** `onde:` modules are only reachable with the `onde:` scheme in both
  CommonJS and ESM:
  ```js
  const lz4 = require("onde:lz4");
  import { dlopen } from "onde:ffi";
  ```
- **Never shadowed onto bare or `node:` specifiers:** `require("ffi")`, `require("loop")`, and
  `require("lz4")` fall through to `node_modules` (`MODULE_NOT_FOUND`), and `require("node:lz4")`
  throws `ERR_UNKNOWN_BUILTIN_MODULE`.
- **Separate from Node's builtin list:** `module.builtinModules` lists only Node-compatible
  builtins so ecosystem code inspecting Node capabilities is never surprised by onde extensions.
- **Disabled features fail explicitly:** If `onde` is built without an optional feature (for
  example `--no-default-features`), loading `onde:ffi` throws an error naming the missing `ffi`
  feature rather than a generic module-not-found error.

## Module overviews

### [`onde:ffi`](ffi.md)
Loads shared libraries with `dlopen` and invokes C symbols through `libffi`. Supports both
declaration-free calls (using explicit scalar boxers and unambiguous JS values, refusing ambiguous
arguments loudly) and declared prototypes with `Struct`, `CArray`, `Ptr`, `Callback`, `ref`,
`toArrayBuffer`, and JSON envelope codecs. Gated at build time by the `ffi` Cargo feature and at
runtime by `--allow-ffi` when `--permission` is active. See also the long-form tutorial in
[docs/ffi-guide.md](../../guides/ffi.md) and [ADR-0010](../../adr/0010-ffi-dlopen.md).

### [`onde:loop`](loop.md)
Exposes onde's event-loop source registry so native libraries or GUI toolkits can share the main
isolate's single blocking point without spinning a polling timer. Supports **poll sources**
(`{ fd, drain }`, polled alongside the runtime's completion channel) and **blocking sources**
(`{ wait, drain }`, where a foreign run loop owns the wait and receives a waker fd so onde timers
and async I/O cut the sleep short). Main isolate only; see [ADR-0014](../../adr/0014-loop-sources.md).

### [`onde:lz4`](lz4.md)
Exposes the pure-Rust `lz4_flex` block codec already linked into `ln-runtime` for bytecode
compression and compile caching. Provides both a safe-by-default size-prepended API
(`compress` / `decompress` with a pre-allocation `maxOutputLength` cap) and a raw block API
(`compressBlock` / `decompressBlock`) for external format interop. See
[ADR-0015](../../adr/0015-lz4-stdlib-bytecode.md).

### [`onde:plugin`](plugin.md)
Provides read-only introspection over configured plugin roots (`roots()`, `list()`, `manifest(id)`,
`resolve(id)`) without ever loading or evaluating a plugin, alongside the `onde:plugin/<id>` module
resolution rule (`ONDE_PLUGIN_PATH` → `<exe-dir>/onde-plugins/` → `<project>/plugins/`). See
[ADR-0012](../../adr/0012-plugins.md) and the first-party native GUI plugin guide in
[docs/gui-plugin.md](../gui/plugin.md).

### [`onde:zstd`](zstd.md)
Exposes standard Zstandard (RFC 8878) frame compression and decompression over the `zstd` crate
(`compress` / `decompress` with a bounded `maxOutputLength` cap). Used for `.tar.zst` plugin
archives in `tuckbox plugin` and interoperable with Node's `zlib.zstdDecompressSync()`. Gated
behind the `zstd` Cargo feature (default on in `ln-cli` and `ln-runtime`). See
[ADR-0012](../../adr/0012-plugins.md).
