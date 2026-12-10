# `onde:lz4`

Fast synchronous LZ4 block compression and decompression backed by the pure-Rust `lz4_flex` codec.

- **Specifier:** `require("onde:lz4")` / `import * as lz4 from "onde:lz4"`
- **Cargo feature:** Always included (shared with `ONDE_COMPILE_CACHE`, `--compress lz4` compiled payloads, and embedded stdlib bytecode)
- **Permission gate:** None (CPU-only, no filesystem or network access)
- **Design record:** [ADR-0015](../../adr/0015-lz4-stdlib-bytecode.md)

## Overview

`onde:lz4` exposes two complementary synchronous block APIs:

1. **Size-prepended block (`compress` / `decompress`):** Prepends the 4-byte little-endian
   uncompressed length to the LZ4 block (matching `lz4_flex::block::compress_prepend_size`).
   `decompress` enforces a pre-allocation `maxOutputLength` cap (default **256 MiB**) so untrusted
   input cannot trigger a decompression-bomb allocation.
2. **Raw block (`compressBlock` / `decompressBlock`):** Emits and decodes raw LZ4 block bytes with
   no header, for interop with external C, Rust, or database payloads that store the uncompressed
   size out-of-band.

> **Note:** `onde:lz4` implements the **LZ4 block format**, not the `.lz4` CLI frame format
> (`0x184D2204` magic). For gzip/deflate/brotli streaming formats, use `node:zlib` or
> `CompressionStream` / `DecompressionStream`.

## Input and output types

- **Accepted inputs (`input`):** `string` (encoded as UTF-8), `Buffer`, `Uint8Array`, any
  `TypedArray`, `DataView`, or `ArrayBuffer`.
- **Return value:** Always returns a Node `Buffer`.

## API

### `compress(input)`

Compresses `input` into a size-prepended LZ4 block (`[u32le uncompressed_len][lz4_block_bytes]`).

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- Returns: `Buffer`

### `decompress(input[, options])`

Decompresses a size-prepended LZ4 block produced by `compress()` (or any compatible
4-byte-LE-prefixed LZ4 block encoder).

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- `options` *(optional object)*:
  - `maxOutputLength` *(number, default `268435456` / 256 MiB)*: Maximum permitted uncompressed
    byte length. Checked against the 4-byte size prefix **before** allocating the output buffer;
    exceeding it throws `ERR_BUFFER_TOO_LARGE`. Pass `0` to disable the cap.
- Returns: `Buffer`

### `compressBlock(input)`

Compresses `input` into a raw LZ4 block without any length prefix.

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- Returns: `Buffer`

### `decompressBlock(input, uncompressedSize)`

Decompresses a raw LZ4 block given its known `uncompressedSize`.

- `input`: `string | Buffer | TypedArray | DataView | ArrayBuffer`
- `uncompressedSize` *(number)*: Non-negative safe integer specifying the expected output byte
  length.
- Returns: `Buffer`

## Examples

### Size-prepended round trip with output cap

```js
const lz4 = require("onde:lz4");

const payload = "hello onde ".repeat(1000);
const compressed = lz4.compress(payload);
console.log(payload.length, "->", compressed.length);

const restored = lz4.decompress(compressed, { maxOutputLength: 1024 * 1024 });
console.log(restored.toString("utf8") === payload); // true
```

### Raw block interop

```js
const lz4 = require("onde:lz4");

const src = Buffer.from("raw block payload ".repeat(100));
const block = lz4.compressBlock(src);

// Store `src.length` in your own framing header, then decode:
const out = lz4.decompressBlock(block, src.length);
console.log(out.equals(src)); // true
```

## Error codes

| Code | Meaning |
|---|---|
| `ERR_INVALID_ARG_TYPE` | `input` is not a string/binary view, `options` is not an object, or `maxOutputLength`/`uncompressedSize` is not a number |
| `ERR_OUT_OF_RANGE` | `maxOutputLength` or `uncompressedSize` is negative, non-integer, or exceeds `Number.MAX_SAFE_INTEGER` |
| `ERR_BUFFER_TOO_LARGE` | Size prefix in `decompress()` exceeds `options.maxOutputLength` |
| `Z_DATA_ERROR` | Input is shorter than 4 bytes, contains corrupt LZ4 block data, or decoded length does not match the size prefix |
