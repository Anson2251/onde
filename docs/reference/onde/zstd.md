# `onde:zstd`

Synchronous Zstandard (zstd) frame compression and decompression backed by the `zstd` crate.

- **Specifier:** `require("onde:zstd")` / `import * as zstd from "onde:zstd"`
- **Cargo feature:** `zstd` (default on in `ln-cli` and `ln-runtime`; omitted by `--no-default-features`)
- **Permission gate:** None (CPU-only, no filesystem or network access)
- **Design record:** [ADR-0012](../../adr/0012-plugins.md) · [plugins-plan.md](../../plans/plugins-plan.md)

## Overview

`onde:zstd` exposes synchronous standard zstd frame compression and decompression (RFC 8878, magic
`0xFD2FB528`). Archives produced by `compress()` are standard `.zst` frames interoperable with the
`zstd` CLI, Rust `zstd`, and Node's `zlib.zstdDecompressSync()`.

Decompression runs through a bounded streaming decoder enforcing a pre-allocation `maxOutputLength`
cap (default **256 MiB**) so untrusted or malformed frames cannot trigger unbounded memory
allocation.

## Input and output types

- **Accepted inputs (`input`):** `string` (encoded as UTF-8), `Buffer`, `Uint8Array`, any
  `TypedArray`, `DataView`, or `ArrayBuffer`.
- **Return value:** Always returns a Node `Buffer`.

## API

### `compress(input[, options])`

Compresses `input` into a standard zstd frame.

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- `options` *(optional object)*:
  - `level` *(number, default `3`)*: Integer compression level in `1..=22`.
- Returns: `Buffer`

### `decompress(input[, options])`

Decompresses one or more concatenated zstd frames produced by `compress()` or any standard zstd
encoder.

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- `options` *(optional object)*:
  - `maxOutputLength` *(number, default `268435456` / 256 MiB)*: Maximum permitted uncompressed
    byte length. Reading stops at `maxOutputLength + 1` bytes and throws `ERR_BUFFER_TOO_LARGE`.
    Pass `0` to disable the cap.
- Returns: `Buffer`

## Example

```js
const zstd = require("onde:zstd");

const payload = "hello onde ".repeat(1000);
const compressed = zstd.compress(payload, { level: 9 });
console.log(payload.length, "->", compressed.length);

const restored = zstd.decompress(compressed, { maxOutputLength: 1024 * 1024 });
console.log(restored.toString("utf8") === payload); // true
```

## Error codes

| Code | Meaning |
|---|---|
| `ERR_INVALID_ARG_TYPE` | `input` is not a string/binary view, `options` is not an object, or `level`/`maxOutputLength` is not a number |
| `ERR_OUT_OF_RANGE` | `level` is outside `1..=22`, or `maxOutputLength` is negative, non-integer, or exceeds `Number.MAX_SAFE_INTEGER` |
| `ERR_BUFFER_TOO_LARGE` | Decompressed stream exceeds `options.maxOutputLength` |
| `Z_DATA_ERROR` | Input is empty or contains corrupt/truncated zstd frame data |
