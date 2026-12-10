# `onde:ffi`

`dlopen`-based foreign function interface over `libffi` for calling C shared libraries directly from
JavaScript.

- **Specifier:** `require("onde:ffi")` / `import ... from "onde:ffi"`
- **Cargo feature:** `ffi` (default on in `ln-cli` and `ln-runtime`; omitted by `--no-default-features` and `ln-embed`)
- **Permission gate:** `ffi.load` (`--permission --allow-ffi` or `"ffi": { "load": true }` in a policy file)
- **Deep dive:** [docs/ffi-guide.md](../../guides/ffi.md) · [docs/ffi-plan.md](../../plans/ffi-plan.md) · [ADR-0010](../../adr/0010-ffi-dlopen.md)

## Quick example

```js
const ffi = require("onde:ffi");

const libc = ffi.dlopen(ffi.libcName, {
    abs: { args: [ffi.i32], ret: ffi.i32 },
    strlen: { args: [ffi.cstring], ret: ffi.usize },
});

console.log(libc.symbols.abs(-42));       // 42
console.log(libc.symbols.strlen("onde")); // 4n (usize returns BigInt on 64-bit targets)

libc.close();
```

## Enabling and permissions

When `--permission` is off (the default), `onde:ffi` works immediately. When `--permission` is
enabled, `dlopen` requires the `ffi.load` capability:

```sh
onde --permission --allow-ffi app.js
```

```js
if (process.permission.has("ffi.load")) {
    const ffi = require("onde:ffi");
    // ...
}
```

Native code executes inside the host process outside JavaScript's memory safety boundary; granting
`ffi.load` is equivalent to trusting the native library completely.

## Loading libraries

### `dlopen(path[, declarations])`

Opens a shared library (`path` may be an absolute path, soname, or `libcName`) and returns a
library handle.

- `declarations` *(optional object)*: maps symbol names to call signatures `{ args: [...], ret }`
  (plus optional `variadic: true` for C variadic functions).
- Returns a library object with:
  - `lib.symbols` — declared callables (when `declarations` is provided) and direct/inferred symbol
    access.
  - `lib.api(name, signature)` — binds an additional symbol on demand with `{ args, ret }`.
  - `lib.close()` / `lib[Symbol.dispose]()` — closes the library handle; calling symbols after
    `close()` throws `ERR_FFI_CLOSED`.

### `libcName`

Platform-appropriate C runtime library name reported by the host (`"libc.dylib"` on macOS,
`"libc.so.6"` on glibc Linux, `"libc.so"` on musl Linux, `"ucrtbase.dll"` on Windows) so scripts do
not hardcode OS-specific names for standard C functions. On Windows, Win32 OS APIs live in their own
system DLLs (such as `"kernel32.dll"` or `"user32.dll"`) and are opened with `dlopen()` the same
way.

## Type vocabulary and boxers

All scalar types act both as **type tokens** in declarations and as **boxer functions** for
declaration-free calls (e.g. `ffi.i32(42)`):

| Export | C equivalent | Width / JS representation |
|---|---|---|
| `i8`, `i16`, `i32` | `int8_t`, `int16_t`, `int32_t` | Signed integer (`number`) |
| `u8`, `u16`, `u32` | `uint8_t`, `uint16_t`, `uint32_t` | Unsigned integer (`number`) |
| `i64`, `u64` | `int64_t`, `uint64_t` | 64-bit integer (`bigint` or safe integer) |
| `isize`, `usize` | `intptr_t` / `ssize_t`, `size_t` | Pointer-width integer (`bigint` on 64-bit) |
| `cLong` | `long` | Target C `long` width |
| `f32`, `f64` | `float`, `double` | IEEE-754 float (`number`) |
| `bool` | `_Bool` | 8-bit boolean (`boolean`) |
| `cstring` | `const char *` | NUL-terminated UTF-8 string |
| `voidType` | `void` | Return type only (alias `"void"`) |
| `buffer` | `void *` / `uint8_t *` | Pointer to a `Uint8Array` / `Buffer` / `ArrayBuffer` view |
| `buffer_length` | `size_t` | Byte length companion for `buffer` |

String aliases (`"i32"`, `"u64"`, `"f64"`, `"cstring"`, `"void"`, `"ptr"`, etc.) are also accepted
in declarations.

### Declaration-free inference

When calling an undeclared symbol, `onde:ffi` never guesses ambiguous C types:
- Boxed scalars (`ffi.i32(1)`), `Ptr`, `Callback`, `Buffer`/`Uint8Array`, and strings carry an
  unambiguous C representation.
- Values whose C width/ABI is ambiguous (such as an unboxed JS number with a fractional part, a
  bare JS function, or a struct without a declaration) throw `ERR_FFI_AMBIGUOUS_ARGUMENT` naming the
  argument index.

## Pointers and memory

| Export | Purpose |
|---|---|
| `Ptr` / `Ptr.of(type)` | Pointer type token and wrapper holding a raw native address (`BigInt`) |
| `ptr(view)` | Returns a `Ptr` to the underlying memory of a `TypedArray` / `Buffer` / `DataView` |
| `ref(type[, initial])` | Allocates an out-parameter slot on the heap with `.ptr`, `.value`, `.free()`, and `[Symbol.dispose]()` |
| `read.<type>(addr[, offset])` | Reads a scalar (`i8`..`f64`, `isize`, `usize`, `cLong`), `ptr`, or `cstring` from memory |
| `CString(addr[, offset[, length]])` | Copies a UTF-8 C string from a native pointer (throws `ERR_FFI_INVALID_ADDRESS` on null) |
| `toArrayBuffer(addr, offset, length[, deallocator, context])` | Wraps native memory as an `ArrayBuffer`, optionally invoking a C deallocator when collected |
| `errno()` | Returns the thread-local C `errno` captured after the most recent FFI call |

## Structs, arrays, callbacks, and JSON

- **`Struct`**: Base class / `Struct.define(name, fields)` for C ABI-compatible structs computed by
  `libffi` (`size`, `align`, field offsets). Supports owned instances, zero-copy memory views,
  nested structs, `toPlain()`, and `toJSON()`.
- **`CArray(elementType, count)`**: Fixed-length C array type for struct fields and memory views.
- **`Callback`**: Creates a `libffi` closure wrapping a JavaScript function (`new Callback({ args, ret }, fn)`)
  callable from C on the isolate thread (for example comparators passed to `qsort`). Call
  `.close()` when no longer needed.
- **`revive(json)`**: Revives `$onde` typed JSON envelopes produced by struct serialization
  (`BigInt`, `NaN`/`±Infinity`, etc.). Pointers are encode-only and throw `ERR_FFI_NOT_REVIVABLE`.

## Tracing and debugging

Enable synchronous stderr FFI call tracing (flushed before each call so the last line survives a
native crash):

```sh
onde --trace-ffi app.js        # summary (library, symbol, caller frame)
onde --trace-ffi=full app.js   # includes layouts and argument values
```

`ONDE_FFI_TRACE=summary` or `ONDE_FFI_TRACE=full` enables the same trace via environment variable.

## Error codes

| Code | Meaning |
|---|---|
| `ERR_ACCESS_DENIED` | `--permission` is enabled without `--allow-ffi` (`ffi.load`) |
| `ERR_FFI_AMBIGUOUS_ARGUMENT` | Undeclared call received a value whose C type cannot be safely inferred |
| `ERR_FFI_MISSING_ARGUMENT` | Fewer arguments passed than declared |
| `ERR_FFI_SIGNATURE_CONFLICT` | Boxed argument type disagrees with the declared ABI class |
| `ERR_FFI_CLOSED` | Library handle or `Callback` was already closed |
| `ERR_FFI_INVALID_ADDRESS` | Null or invalid pointer passed to `CString` / memory read |
| `ERR_FFI_RECURSIVE_STRUCT` | Struct definition references itself directly by value |
| `ERR_FFI_UNSUPPORTED_LAYOUT` | Unsupported struct or pointer layout |
| `ERR_FFI_UNSUPPORTED_THREADSAFE` | Attempted to create a cross-thread callback (not supported) |
| `ERR_FFI_UNKNOWN_CODEC` / `ERR_FFI_NOT_REVIVABLE` | Invalid or non-revivable `$onde` JSON envelope |
