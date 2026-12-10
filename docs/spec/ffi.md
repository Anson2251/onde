# Foreign Function Interface (`onde:ffi`) Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0010](../adr/0010-ffi-dlopen.md), [ffi-plan.md](../plans/ffi-plan.md), [FFI Guide](../guides/ffi.md)

---

## 1. Scope & Terminology

This specification normatively defines the `onde:ffi` native foreign function interface implemented across `crates/ln-ffi`, `crates/ln-runtime/src/host/ffi.rs`, and `js/lib/ffi.js`.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in RFC 2119.

- **Namespace:** The module **MUST** be imported exclusively via the `onde:ffi` specifier. Bare `"ffi"` falls through to normal module resolution (`MODULE_NOT_FOUND`), `"node:ffi"` **MUST** fail with `ERR_UNKNOWN_BUILTIN_MODULE`, and `module.builtinModules` **MUST NOT** list `ffi` or `onde:ffi`.
- **Build & Platform Gate:** `onde:ffi` is compiled only when the Cargo `ffi` feature is enabled (on in `ln-cli` default builds, off in `--no-default-features`). Without `ffi`, `require("onde:ffi")` **MUST** throw `ERR_UNKNOWN_BUILTIN_MODULE`. `crates/ln-ffi` enforces at compile time: macOS or Linux, `aarch64` (`FFI_DEFAULT_ABI = 1`) or `x86_64` (`FFI_DEFAULT_ABI = 2`), little-endian, linked against system `libffi` (≥ 3.3 for `ffi_get_struct_offsets`).

---

## 2. Module Exports & Library Handle (`dlopen`)

### 2.1 Exports of `onde:ffi`

`onde:ffi` exports exactly the following 31 properties (`js/lib/ffi.js`):

| Category | Exported Identifiers |
| --- | --- |
| Loading & Calls | `dlopen`, `libcName`, `errno` |
| Types (Scalars) | `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `isize`, `usize`, `cLong`, `f32`, `f64`, `bool`, `voidType`, `cstring` |
| Types (Compound / Arg-Only) | `Ptr`, `CArray`, `Struct`, `Callback`, `buffer`, `buffer_length` |
| Memory & Serialization | `ref`, `ptr`, `read`, `CString`, `toArrayBuffer`, `revive` |

- `libcName` is a target string reported by the host: `"libc.dylib"` on macOS, `"libc.so.6"` on Linux glibc, `"libc.so"` on Linux musl (and `"ucrtbase.dll"` on Windows).
- `onde:ffi` does **NOT** export `libc`, `openLibc`, `alloc`, `write`, or `free` on the public module surface. (Raw allocation/write primitives exist only on `__ln_host.ffi`; public JS uses `ref(T)`, `read.*`, `CString`, `ptr(view)`, `toArrayBuffer`, and `Struct.view(addr)`.)

### 2.2 `dlopen(path, declarations?, options?)`

- `path` **MUST** be a `string` without NUL bytes; it is passed unchanged to `libloading::Library::new` (`dlopen`), throwing `ERR_FFI_DLOPEN` on failure.
- `declarations` (optional object) maps symbol names to `{ args?, ret?, varargs? }`. Deno aliases `parameters` (for `args`) and `result` (for `ret`) are accepted when the primary key is `undefined`. Omitted `args` defaults to `[]`; omitted `ret` defaults to `i32`.
- Every declared type and `buffer_length` pairing is validated eagerly during `dlopen`. If any declaration fails validation, `dlopen` **MUST** close the underlying library handle before rethrowing.
- `options` (optional object) accepts `{ strict?: boolean }`:
  - When `strict === true`, every declared symbol is resolved immediately at `dlopen` (`ERR_FFI_SYMBOL_NOT_FOUND` on missing symbol), and `lib.call` / `lib.fn` **MUST** reject undeclared symbols with `ERR_FFI_UNDECLARED`.
  - When `strict` is falsy (default), symbol addresses are resolved lazily and cached on first call or `address()` lookup.
- For every non-variadic declared symbol whose `ffi_cif` prepares cleanly, the host creates a pre-bound `DeclaredPlan` (`callPlan` fast path); symbols whose parameters are all direct types (scalars other than `bool`, `cstring`, `Ptr`) pass JS arguments directly to Rust without an intermediate JS marshal array.

#### Library Handle Surface

| Member | Contract |
| --- | --- |
| `path` | String path passed to `dlopen`. |
| `symbols` | Object mapping each declared symbol name to a bound callable function. |
| `call(name, args?, ret?, options?)` | Invokes `name` with iterable `args` (default `[]`), optional return type `ret`, and optional `{ varargs?: boolean \| number }`. |
| `fn(name, ret?, options?)` | Returns a cached reusable wrapper function for `(name, ret, varargs)`. |
| `address(name)` | Resolves `name` via `dlsym` and returns a `Ptr` (`ERR_FFI_SYMBOL_NOT_FOUND` if absent). |
| `close()` | Unloads the library and marks `closed = true`. Idempotent once closed. Throws `ERR_FFI_LIVE_REFERENCES` if any call is in flight (`calls_in_flight > 0`) or any deallocator-backed external buffer belongs to this library (or any global external buffer is live when the library's canonical path is unknown). |
| `closed` | Read-only boolean getter reflecting closed state. |
| `[Symbol.dispose]()` | Invokes `close()`, supporting `using lib = dlopen(...)`. |

Any call to `call`, `fn`, `address`, or a `symbols.*` wrapper after `close()` **MUST** throw `ERR_FFI_CLOSED`.

---

## 3. Type System & ABI Mapping

Every FFI type object exposes lazy `.bytes` (`sizeof`) and `.align` (`_Alignof`) getters queried from `libffi` (`TypeTable::type_info`). Non-struct types are interned by value in the isolate's `TypeTable` (with ID `0` reserved for `void`, whose `ffi_type.size` is `1` per libffi requirements while its logical `bytes` is `0`). Each `Struct` class receives a unique nominal type ID.

### 3.1 Built-in Types & String Aliases

| Token | String Alias | C ABI Type | JS Input Coercion | JS Output Type |
| --- | --- | --- | --- | --- |
| `i8`, `i16`, `i32` | `"i8"`, `"i16"`, `"i32"` | `int8_t` / `int16_t` / `int32_t` | Integer `number` or in-range `bigint` | `number` |
| `u8`, `u16`, `u32` | `"u8"`, `"u16"`, `"u32"` | `uint8_t` / `uint16_t` / `uint32_t` | Non-negative integer `number` or in-range `bigint` | `number` |
| `i64`, `u64` | `"i64"`, `"u64"` | `int64_t` / `uint64_t` | In-range `bigint` or safe-integer `number` | `bigint` |
| `isize`, `usize` | `"isize"`, `"usize"` | `intptr_t` / `uintptr_t` (`POINTER_BITS`) | Same as `i64`/`u64` on 64-bit | `bigint` (64-bit) |
| `cLong` | `"cLong"` | Signed C `long` (`LONG_BITS`) | Same as `i64` on LP64 | `bigint` (LP64) |
| `f32`, `f64` | `"f32"`, `"f64"` | `float` / `double` | `number` (`f32` rounds via `Math.fround`) | `number` |
| `bool` | `"bool"` | `uint8_t` (`FFI_TYPE_UINT8`) | Strict `boolean` | `boolean` |
| `voidType` | `"void"`, `"voidType"` | `void` (return only) | Forbidden as parameter/field | `undefined` |
| `cstring` | `"cstring"` | `char *` (`FFI_TYPE_POINTER`) | `string` (NUL-terminated arena copy), `null`, or pointer | `string` or `null` |
| `Ptr`, `Ptr.of(T)` | `"ptr"` | `void *` / `T *` (`FFI_TYPE_POINTER`) | `Ptr`, `Callback`, `ref`, `bigint >= 0n`, or `null` | `Ptr` or `null` |
| `Callback`, `Callback.of(args, ret)` | *(none)* | Function pointer (`FFI_TYPE_POINTER`) | Live `Callback`, `Ptr`, `ref`, `bigint`, or `null` | Callable fn (with `.address`/`.ptr`) or `null` |
| `buffer` | `"buffer"` | `void *` (argument-only) | `TypedArray`/`DataView` (backing ptr) or pointer | N/A |
| `buffer_length` | `"buffer_length"` | `usize` (argument-only) | `TypedArray`/`DataView` (`byteLength`) or `usize` | N/A |
| `CArray.of(T, n)` | *(none)* | Inline C array `T[n]` (layout-only, `n >= 1`) | Array or `TypedArray` of length `n` (struct field) | Array (or `Uint8Array` on assigned `u8` field) |
| `class extends Struct` | *(none)* | `FFI_TYPE_STRUCT` via `ffi_get_struct_offsets` | Instance or plain initializer object | `Struct` instance |

### 3.2 Structural Restrictions

1. **`buffer_length` pairing:** A `buffer_length` parameter in a declaration **MUST** immediately follow a `buffer` parameter; otherwise `dlopen` throws `ERR_FFI_UNSUPPORTED_LAYOUT`.
2. **Inline arrays by value:** `CArray.of(T, n)` and any `Struct` containing an inline array field (directly or nested) **MUST** be rejected as a by-value call argument, return type, or callback parameter/return with `ERR_FFI_UNSUPPORTED_LAYOUT`. Such types **MAY** be passed by pointer (`Ptr.of(S)` / `ref(S)`).
3. **`void` arguments/fields:** Passing `voidType` as a parameter, struct field, or inline array element **MUST** be rejected (`ERR_FFI_SIGNATURE_CONFLICT` / `ERR_FFI_UNSUPPORTED_LAYOUT`).
4. **Bare numbers as pointers:** Plain JS `number` values **MUST NOT** be accepted in pointer call parameter slots (`ERR_INVALID_ARG_TYPE`).

---

## 4. Signature Resolution, Inference & Plan Cache

### 4.1 Three-Tier Argument Resolution

1. **Declared parameters:** Authoritative. Argument count **MUST** equal `args.length` for non-variadic symbols, or be `>= args.length` for `varargs: true` (`ERR_FFI_MISSING_ARGUMENT`).
2. **Boxed scalar values:** Calling any scalar token (e.g., `i32(x)`, `f64(2)`, `u64(1n)`) produces a frozen boxed value carrying its explicit type. Against a declared parameter, mixing pointer and non-pointer ABI classes throws `ERR_FFI_SIGNATURE_CONFLICT`.
3. **Unambiguous inference (undeclared symbols & variadic tails):**

| JS Value | Inferred C Type | Notes |
| --- | --- | --- |
| `undefined` | *Throws `ERR_FFI_MISSING_ARGUMENT`* | Use `null` for a null pointer. |
| `null` | `Ptr` (`0`) | Null pointer. |
| Boxed scalar (`i32(x)`, etc.) | Box's declared type | Explicit type assertion. |
| `Ptr` / `Callback` / `ref` | `Ptr` / `Callback` type / `Ptr` | Uses handle's address. |
| `string` | `cstring` | NUL-terminated UTF-8 arena copy for call duration. |
| `boolean` | `bool` | `uint8_t` (`0` or `1`). |
| `bigint` | `i64` | Signed 64-bit integer. |
| `number` (QuickJS int-tagged, `numberTag === 0`) | `i32` | Only engine int-tagged values infer `i32`. |
| `number` (QuickJS float-tagged, `numberTag !== 0`) | *Throws `ERR_FFI_AMBIGUOUS_ARGUMENT`* | Includes `2 * 0.5`, fractional values, and values outside `i32` range. |
| `TypedArray` / `DataView` | `buffer` (`Ptr`) | Passes backing byte pointer. |
| Bare `function` / `Struct` instance / other | *Throws `ERR_FFI_AMBIGUOUS_ARGUMENT`* | Must wrap in `Callback`, declare signature, or use `ref(T)`. |

### 4.2 Variadic Default Promotions

For variadic tail arguments (arguments at index `>= fixed`, where `fixed` is `declared.args.length`, `1` when `options.varargs === true`, or `options.varargs` when a number), C default argument promotions **MUST** be applied before `ffi_prep_cif_var`:
- `f32` promotes to `f64`.
- Signed/unsigned integer scalars with `bits < 32` (`i8`, `u8`, `i16`, `u16`, `bool`) promote to `i32`.

`ffi_prep_cif_var` requires `1 <= fixed <= total_args` (`ERR_FFI_SIGNATURE_CONFLICT` otherwise). For a declared non-variadic symbol, a call-site `options.varargs` is ignored.

### 4.3 Return Type & ABI Refinement

- Omitted `ret` defaults to `declared.ret` (if declared) or `i32` (if undeclared).
- If a symbol is declared and an explicit call-site `ret` is provided, `ret` **MUST** share the declared return's `AbiClass` (`Pointer`, `Int(bits)`, `F32`, `F64`, `Void`, `Struct`). Any cross-class or cross-width mismatch throws `ERR_FFI_SIGNATURE_CONFLICT`.
- A `Struct` return **MAY** only be refined to the exact same `Struct` class (`ret === declared.ret`); a different class throws `ERR_FFI_SIGNATURE_CONFLICT`.

### 4.4 Per-Symbol Plan Cache Limit

`Library::plan` caches prepared `ffi_cif` plans per symbol keyed by `(shape, ret_id)`, where `shape` is the comma-separated list of registered argument type IDs. Each symbol retains at most `MAX_PLANS_PER_SYMBOL = 4` distinct `(shape, ret_id)` plans. Attempting to cache a 5th distinct plan for the same symbol **MUST** throw `ERR_FFI_SHAPE_LIMIT`.

---

## 5. Structured Data (`Struct`, `CArray`, Views & JSON Codecs)

### 5.1 `Struct` Definition & Object Model

A `Struct` type is declared either by subclassing `Struct` with `static fields = [[name, type, count?], ...]` or via `Struct.define(fields, { name?, ffiName? })`. Constructing `new Struct()` directly throws `TypeError` (`ERR_FFI_UNSUPPORTED_LAYOUT`).

- **Field table validation:** `fields` **MUST** be non-empty; each entry is `[name, type]` or `[name, type, count]` (positive integer `count` creates an inline `CArray`). Field names **MUST** match `/^[A-Za-z_][A-Za-z0-9_]*$/` and be unique. Direct or indirect by-value recursion throws `ERR_FFI_RECURSIVE_STRUCT` (self-reference via `Ptr.of(Self)` is permitted).
- **Layout:** Computed lazily once via `ffi_get_struct_offsets` and cached per class. Static properties: `.ffiName`, `.bytes`, `.align`, `.offsets` (frozen array), `.fieldCount`, `.offsetOf(name)`, `.fieldOf(name)`.
- **Instances:** Decoded JS value objects (not backed by native memory). Non-reserved field names get enumerable prototype getter/setter accessors; reserved names (`get`, `set`, `has`, `size`, `bytes`, `keys`, `values`, `entries`, `forEach`, `toJSON`, `toPlain`, `then`, `address`, `toString`, `constructor`, `__proto__`) remain accessible through the Map-like API (`.get(name)`, `.set(name, val)`, `.has(name)`, `.size`, `.bytes`, `.keys()`, `.values()`, `.entries()`, `.forEach()`, `[Symbol.iterator]()`). Uninitialized fields default to `0` / `0n` / `false` / `null` / zero-filled `Uint8Array` / recursive defaults.

### 5.2 Live Memory Views (`Struct.view(address)`)

`MyStruct.view(address)` returns a live view reading and writing native memory directly at `address + offset` without copying the whole struct. Nested struct fields return sub-views; inline array fields return a `Proxy`-backed array view (`length`, numeric indices, `get`/`set`, `toJSON`). Writing a `cstring` field through a struct view **MUST** throw `ERR_FFI_UNSUPPORTED_LAYOUT` (the string bytes would have no owner).

### 5.3 JSON Serialization & Codecs

- `struct.toJSON()` encodes lossy JS types using tagged `{ $onde: { t, v } }` envelopes:
  - 64-bit integers (`i64`, `u64`, `isize`, `usize`, `cLong`): `{ $onde: { t: "bigint", v: "<decimal>" } }`
  - Non-finite floats or `-0` (`f32`/`f64`): `{ $onde: { t: "f64", v: "NaN" | "Infinity" | "-Infinity" | "-0" } }`
  - Inline `u8` arrays: `{ $onde: { t: "u8array", v: "<base64>" } }`
  - Non-null pointers / callbacks: `{ $onde: { t: "ptr", v: "0x<hex>" } }` (encode-only)
- `struct.toPlain()` emits plain JSON-friendly values without `$onde` envelopes (safe-range 64-bit ints as `number`, others as decimal `string`; `u8` arrays as base64; pointers as hex strings).
- `MyStruct.fromJSON(obj)` and `revive(json)` decode `$onde` envelopes via the isolate-wide registry (`Struct.codec(name, { encode, decode })`, readable via `Struct.codecs`). Unregistered tags throw `ERR_FFI_UNKNOWN_CODEC`; any `"ptr"` envelope or non-null pointer field throws `ERR_FFI_NOT_REVIVABLE`.

---

## 6. Pointers, Memory & Resource Disposal

| API | Contract |
| --- | --- |
| `new Ptr(addr, type?)` / `Ptr.from(addr)` / `Ptr.of(T)` | Wraps unsigned `bigint` `.address` (enumerable) and non-enumerable `.type`. Exposes `.hex`, `.add(offset)`, `.deref()` (requires typed `Ptr.of(T)`, else `ERR_FFI_UNSUPPORTED_LAYOUT`), `.toString()`, `[Symbol.toPrimitive]()`. |
| `ptr(view)` | Returns a `Ptr` to the backing bytes of a `TypedArray` or `DataView` (or returns a `Ptr` unchanged). |
| `ref(type)` | Allocates `type.bytes` zero-filled bytes (`calloc`) and returns `{ address, bytes, value (get/set), free(), [Symbol.dispose]() }`. Registers a `FinalizationRegistry` fallback to call `free()` if collected without explicit disposal; `free()` is idempotent and unregisters the finalizer. |
| `read.<type>(addr, offset?)` | One-shot native memory readers for `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `isize`, `usize`, `cLong`, `f32`, `f64`, `ptr`, and `cstring` (returns `null` on null pointer). |
| `CString(addr, offset?, length?)` | Copies UTF-8 (lossy) from native memory (`CStr` NUL-terminated when `length` omitted, or exact `length` bytes). Null `addr` **MUST** throw `ERR_FFI_INVALID_ADDRESS`. |
| `toArrayBuffer(addr, offset?, length?, deallocator?, context?)` | Wraps `[addr + offset, length)` as an external `ArrayBuffer`. Null address with non-zero length throws `ERR_FFI_INVALID_ADDRESS`. When `deallocator` is non-zero, invokes `void (*)(void *ptr, void *ctx)` on GC or detach and increments the owning library's `live_external` counter (matched via `dladdr`) and isolate `external_live` counter so `lib.close()` throws `ERR_FFI_LIVE_REFERENCES` while live. |
| `errno()` | Returns the thread-local C `errno` captured immediately after the most recent `ffi_call` and resets the stored value to `0`. |

`dlopen()` handles, `Callback` instances, and `ref()` handles all implement `[Symbol.dispose]()` delegating to `close()` / `free()`.

---

## 7. Callbacks, Threading & Re-entrancy

- **Construction:** `new Callback(fn, { args?, ret?, threadsafe? })` allocates a 128-byte executable `libffi` closure (`ffi_closure_alloc` + `ffi_prep_closure_loc`, throwing `ERR_FFI_CALLBACK_ALLOC` on failure) and exposes `.ptr` (`Ptr`) and `.address` (`bigint`).
- **Same-thread only (`threadsafe`):** Passing `threadsafe: true` **MUST** throw `ERR_FFI_UNSUPPORTED_THREADSAFE`. Every `Closure` records `std::thread::current().id()` at creation; if native code invokes the trampoline from any foreign thread, the trampoline **MUST NOT** enter QuickJS—it zeroes the return buffer (when `ret_entry.bytes > 0`) and returns immediately.
- **Re-entrancy & in-flight guards:** `FfiState` tracks `calls_in_flight` around `ln_ffi::invoke`. Re-entering FFI from inside a callback is permitted (`TypeTable` uses interior mutability and library borrows drop before `ffi_call`). Calling `lib.close()` or `callback.close()` while `calls_in_flight > 0` **MUST** throw `ERR_FFI_LIVE_REFERENCES`.
- **Exception parking:** If a JS callback throws, the host catches the exception, stores it in `FfiState.pending`, returns a zero value to C so the C stack unwinds cleanly without crossing FFI with an active panic or JS exception, and rethrows the parked exception when the enclosing `call` / `callPlan` / `callAt` returns.
- **Callback-typed returns:** A symbol returning `Callback.of(args, ret)` wraps non-null addresses into a callable JS function backed by `host.ffi.callAt` (carrying `.address` and `.ptr`).
- **CString callback returns:** Returning a JS string from a `ret: cstring` callback allocates a NUL-terminated copy with `libc::malloc`; ownership transfers to the C caller.
- **Disposal:** `callback.close()` / `[Symbol.dispose]()` frees the `ffi_closure` and persistent JS function reference. Passing a closed `Callback` to a callback-typed parameter throws `ERR_FFI_CLOSED`. `FfiState::shutdown()` releases all remaining closures before engine teardown.

---

## 8. Error Codes (`ERR_FFI_*`)

| Code | Raised When |
| --- | --- |
| `ERR_ACCESS_DENIED` | `ffi.load` is not granted under `--permission` (`capability: "ffi.load"`). |
| `ERR_UNKNOWN_BUILTIN_MODULE` | `require("onde:ffi")` in a build without the `ffi` feature, or `require("node:ffi")`. |
| `ERR_FFI_DLOPEN` | `dlopen` failed or library path contains a NUL byte. |
| `ERR_FFI_SYMBOL_NOT_FOUND` | `dlsym` failed, symbol name contains NUL, or `invoke` received null address `0`. |
| `ERR_FFI_UNDECLARED` | `call()` or `fn()` invoked on an undeclared symbol in a `{ strict: true }` library. |
| `ERR_FFI_CLOSED` | Operation on a closed library handle, unknown declared plan, or closed `Callback`. |
| `ERR_FFI_LIVE_REFERENCES` | `lib.close()` while a call or deallocator-backed external buffer is live, or `callback.close()` while a call is in flight. |
| `ERR_FFI_AMBIGUOUS_ARGUMENT` | Inference rejected a float-tagged number, bare function, `Struct` instance, or unsupported JS type. |
| `ERR_FFI_MISSING_ARGUMENT` | Argument is `undefined`, declared arity mismatch, or missing struct field / array element. |
| `ERR_FFI_SIGNATURE_CONFLICT` | Incompatible call-site return refinement, boxed pointer/scalar mismatch, `void` argument, invalid `varargs` fixed count, or `ffi_prep_cif` error. |
| `ERR_FFI_SHAPE_LIMIT` | Symbol exceeded `MAX_PLANS_PER_SYMBOL` (`4`) cached `(shape, ret_id)` plans. |
| `ERR_FFI_RECURSIVE_STRUCT` | By-value `Struct` cycle detected during layout resolution. |
| `ERR_FFI_UNSUPPORTED_LAYOUT` | Inline array or array-containing struct by value, zero-length array, `void` field/element, invalid `buffer_length` pairing, `new Struct()`, `Ptr.deref()` on untyped `Ptr`, or `cstring` write through view. |
| `ERR_FFI_UNSUPPORTED_THREADSAFE` | `new Callback(..., { threadsafe: true })`. |
| `ERR_FFI_CALLBACK_ALLOC` | `ffi_closure_alloc` or `ffi_prep_closure_loc` failed (e.g., missing macOS JIT entitlement). |
| `ERR_FFI_INVALID_ADDRESS` | Null pointer passed to `CString()` or non-zero-length `toArrayBuffer()`. |
| `ERR_FFI_UNKNOWN_TYPE` | Unregistered type ID passed to `TypeTable::get`. |
| `ERR_FFI_UNKNOWN_CODEC` | Malformed `$onde` envelope, unknown `$onde.t` tag, or invalid `f64` envelope value. |
| `ERR_FFI_NOT_REVIVABLE` | Pointer `$onde` envelope or non-null pointer field passed to `revive()` / `Struct.fromJSON()`. |
| `ERR_INVALID_ARG_TYPE` / `ERR_INVALID_ARG_VALUE` | Coercion, range, alignment/count, or descriptor validation failure. |

---

## 9. Crash Tracing (`--trace-ffi` & `ONDE_FFI_TRACE`)

Because a fault inside native code terminates the process before JS can catch it, crash tracing writes `[ffi] ...` lines synchronously to stderr (`fd 2`) using unbuffered `libc::write` **before** entering `ffi_call`.

- **CLI flag:** `--trace-ffi` (defaults to `summary`) or `--trace-ffi=summary` / `--trace-ffi=full` (`require_equals = true`).
- **Environment variable:** `ONDE_FFI_TRACE` (trimmed, ASCII-lowercased): `"1"`, `"summary"`, `"on"`, `"true"` → `Summary`; `"2"`, `"full"`, `"verbose"` → `Full`; any other value → `Off`.
- **Precedence & Inheritance:** An explicit `--trace-ffi` flag overrides `ONDE_FFI_TRACE` (`FfiTrace::or_env`). `Config.inheritable.trace_ffi` propagates to worker threads.

| Event | Level | Format |
| --- | --- | --- |
| Library open | `Summary`, `Full` | `[ffi] open <path>` |
| Declaration | `Summary`, `Full` | `[ffi] declare <path> <name>(<types>[, ...]) -> <ret>` |
| Image base (once/lib) | `Summary`, `Full` | `[ffi] image <path> base=0x<hex>` (from `dladdr` `dli_fbase`, for `atos -l` / `addr2line`) |
| Struct definition | `Full` only | `[ffi] struct <label> bytes=<n> align=<n> <field>:<type>@<offset>, ...` |
| Call entry | `Summary`, `Full` | `[ffi] call <path> <symbol>(<type>=<val>, ...) at <file>:<line>:<col>` |
| Library close | `Summary`, `Full` | `[ffi] close <path>` |

In `Summary` mode, `cstring` values truncate at 24 characters and structs/arrays print as `{<fieldCount>}` / `[<len>]`. In `Full` mode, `cstring` values truncate at 96 characters and structs/arrays expand up to nesting depth 2.

---

## 10. Security & Permissions

- **Two gates:** Compile-time removal via `--no-default-features` (omitting `ffi`), and runtime enforcement via the `ffi.load` capability (`--permission --allow-ffi` or `{ "ffi": { "load": true } }`).
- **Load check:** `host.ffi.load` checks `Capability::FfiLoad` before invoking `Library::open`, so a denied script learns nothing about filesystem existence through loader errors.
- **Trust boundary:** `ffi.load` grants full in-process native execution; loaded libraries bypass all `onde` permission checks and memory safety guarantees. Calling a symbol with mismatched types, dangling pointers, or freed callbacks results in undefined behavior / process crash.

---

## 11. Verification & Conformance

| Harness / Command | Coverage |
| --- | --- |
| `cargo test -p ln-ffi` | Type interning, LP64 scalar sizes, `ffi_get_struct_offsets`, inline array rejection, `AbiClass::refines`, and C fixture smoke tests (`crates/ln-ffi/tests/fixture_smoke.rs`). |
| `./test/ffi/run.sh` | Compiles `test/ffi/fixture/fixture.c` and C layout oracle `test/ffi/layout.c`, runs `inference.test.js`, `call.test.js`, `struct.test.js`, `callback.test.js`, `memory.test.js`, `json.test.js`, `sqlite.test.js`, `trace.sh`, namespace checks (`ffi`, `node:ffi`, `builtinModules`), `--no-default-features` build check, `--permission` / `--allow-ffi` gate check, and `test/perm/cases/inventory.js`. |
| `./test/ffi/trace.sh` | Standalone `--trace-ffi` / `--trace-ffi=full` / `ONDE_FFI_TRACE` format, stderr-only, and flag-precedence assertions. |
