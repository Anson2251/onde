# M11 implementation plan — the web platform: fetch and WebSocket

This is the working contract for M11. [roadmap.md](../roadmap.md#m11--web-platform-fetch-and-websocket-11-10-w)
says *what* ships and *when*; this page says *where* it lives, *how* the pieces fit, and how each
promise is tested. The decisions are [ADR-0013](../adr/0013-web-platform.md).

Status: **planned (2026-11-29); WP1 landed early on 2026-12-01.** Target **1.1**, after M9. Nothing
here changes 1.0, and nothing else starts before M9 closes: WP1 (the stream classes, `stream/web`
and the five globals) is in the tree because it is a self-contained surface that made the polyfill
decision testable, not a start on fetch or WebSocket. The reference runtime is Node 26.13.1 on macOS
arm64; the corpus will be re-recorded from the Node version M9 pins.

Interfaces in this document are **extend, don't rename**: the public names are Node's, and the
internal file names are the ones below unless a work package records a reason to move one.

## 0. What the reference runtime does

Measured on 2026-11-29 against Node 26.13.1. These are the observations the plan is written
against; the implementation records the same shapes in `*.oracle.js` before coding them.

| Surface | Observation | M11 target |
|---|---|---|
| fetch request headers | `host`, `connection: keep-alive`, `accept: */*`, `accept-language: *`, `sec-fetch-mode: cors`, `user-agent: node`, `accept-encoding: gzip, deflate` | same set; order is not contractual |
| fetch response | `type: "basic"`, `url` set, `redirected` false | same |
| `redirect: "manual"` | returns the 30x response, `status` 302, `type: "basic"`, `location` preserved (not `opaqueredirect`) | same (undici behaviour, not the browser spec) |
| `redirect: "follow"` | `redirected: true`, `url` is the final URL | same |
| abort | `DOMException` named `AbortError`, `code` 20, message "This operation was aborted" | same; reuse `js/lib/globals.js`'s abort error |
| network failure | `TypeError: fetch failed`, `cause` set | same |
| gzip response | body decoded; `content-encoding: gzip` and `content-length` remain visible | same |
| chunked response | one `reader.read()` per server write | same: `IncomingMessage` chunk boundaries become stream chunks |
| 204 / 304 | `body === null` | same |
| `Headers` | iteration is lexicographically sorted; `set-cookie` repeats; `getSetCookie()` splits | same |
| `Request` defaults | `mode: "cors"`, `credentials: "same-origin"`, `cache: "default"`, `redirect: "follow"`, `referrer: "about:client"`, `referrerPolicy: ""`, `integrity: ""`, `keepalive: false` | same |
| stream body without `duplex` | `TypeError` | same |
| `integrity` mismatch | `TypeError: fetch failed`, cause "integrity mismatch" | same; buffer only when `integrity` is set |
| `Response` statics | `Response.json`, `Response.redirect`, `Response.error` | same |
| `ReadableStream.from` | present | same |
| WebSocket handshake | offers `permessage-deflate; client_max_window_bits`; sends `sec-fetch-mode: websocket`, `pragma: no-cache`, `cache-control: no-cache`, `accept-language: *`, `user-agent: node`, `accept-encoding: gzip, deflate` | same headers; extension offer differs (D88) |
| WebSocket subprotocol | if a protocol is offered and the server selects none, the connection fails | same |
| WebSocket `binaryType` | default `blob`; assigning `nodebuffer`/`foo` is ignored | same |
| WebSocket bad URL | `SyntaxError`; a URL with a fragment also throws `SyntaxError` | same |
| WebSocket limits | undici defaults: 128 MiB payload, 131 072 fragments | same |
| `Blob` | `type` lowercased; `bytes()`/`stream()` present | same |
| `File` | `name`, `lastModified`, `instanceof Blob` | same |
| clone support | `structuredClone(Blob)` works; `structuredClone(FormData)` throws `DataCloneError` | deferred (D90), both throw |
| buffer/fs helpers | `buffer.resolveObjectURL`, `fs.openAsBlob` exist | deferred (D90) |

## 1. Scope

### 1.1 In scope

| Area | Surface |
|---|---|
| fetch | `fetch`, `Headers`, `Request`, `Response`, `FormData`, request and response bodies of every type, redirects, abort, `integrity`, streaming upload and download |
| Web Streams | `ReadableStream` (default and byte), `WritableStream`, `TransformStream`, both queuing strategies, readers/writers, `pipeTo`/`pipeThrough`/`tee`/`values`/`from`, `TextEncoderStream`, `TextDecoderStream`. The state machines are the pinned `web-streams-polyfill` 4.5.1 build; the text streams are ours (§4) |
| Compression streams | `CompressionStream`, `DecompressionStream` (`gzip`, `deflate`, `deflate-raw`) |
| Blob | `Blob`, `File`, `node:buffer` exports |
| WebSocket | `WebSocket`, `CloseEvent`, `MessageEvent`, `ErrorEvent`; `ws:` and `wss:`; subprotocols; `permessage-deflate`; binary and text frames |
| modules | `node:stream/web`; `node:stream` gains `toWeb`/`fromWeb`; `node:buffer` gains `Blob`/`File` |
| plumbing | global installation, feature behaviour, permission interaction, async-context propagation, benchmarks, docs |

### 1.2 Out of scope (and why)

- **`EventSource`.** Not a global in the reference build (`typeof EventSource === "undefined"`).
- **`WebSocketStream`.** Not in Node.
- **Transferable streams.** Node does not expose them.
- **HTTP/2 and HTTP/3.** Node's fetch defaults to HTTP/1.1 (`allowH2` is opt-in); onde has no h2.
- **Proxy and dispatcher surface.** No undici module, `ProxyAgent`, `setGlobalDispatcher`,
  `NODE_USE_ENV_PROXY`/`--use-env-proxy`, or `dispatcher` option (D87).
- **`Blob` cloning and worker transfer.** `structuredClone`/`postMessage` of `Blob`/`File`/
  `FormData`, `buffer.resolveObjectURL`, `fs.openAsBlob` (D90).
- **WebCrypto global.** `crypto.subtle` exists in `node:crypto` (M7); the browser `crypto` object
  is a separate candidate.
- **A public streaming zlib API.** `node:zlib` stays whole-buffer (D47). If demand appears, the
  internal state machine is the base for `createGunzip` and friends later.
- **Cookies, HTTP cache, referrer rewriting.** Node's fetch does not implement them by default
  either; the options are accepted and ignored exactly where Node ignores them.

## 2. Architecture

```
                 user code
                     │
   fetch.js ─────────┼───────── websocket.js
   Headers            │          WebSocket, CloseEvent,
   Request/Response   │          MessageEvent, ErrorEvent
   Body mixin         │              │
        │             │              │  handshake + frames
        ▼             ▼              ▼
  internal/web/*   stream-web.js   internal/ws/*
  (blob, formdata, (public classes) (handshake, frame,
   headers, body,                   permessage-deflate)
   request, response)
        │                │              │
        └────────┬───────┘              │
                 ▼                      ▼
            http / https           net / tls
                 │                      │
                 └──────┬───────────────┘
                        ▼
              ln-runtime host boundary
                        │
                 zlib state (new)
                 flate2 Inflater/Deflater
```

Five rules hold the shape together:

1. **No second transport.** Fetch uses `http.request`/`https.request`; WebSocket uses
   `net.connect`/`tls.connect`. Every socket therefore passes the existing `net.connect` permission
   check, DNS, and TLS verification.
2. **No second I/O abstraction.** Node `Readable`/`Writable` remain the contract for sockets and
   files; web streams are an independent browser-shaped implementation, and the only bridges
   between the two worlds are the explicit `toWeb`/`fromWeb` functions.
3. **Rust only for state the JavaScript cannot hold.** flate2's incremental inflate/deflate state is
   native state; everything else (queues, controllers, frames, handshake) is JavaScript.
4. **Web Streams are a pinned dependency, not a second implementation.** The WHATWG classes come
   from `web-streams-polyfill` 4.5.1 (MIT, no dependencies, vendored byte-identical under
   `js/vendor/`), adapted by `js/lib/internal/web/streams.js`. Hand-rolling the state machines would
   put the subtle cases in §4.2 on this project; the polyfill is the reference implementation those
   cases are written against. The text and compression streams stay ours because they are
   `TransformStream` users, not stream state machines.
5. **The public names are Node's.** No `onde:` spelling, no `node:fetch` module, no extra options.
   `fetch`/`WebSocket` are globals; `stream/web` and the `buffer` exports are modules.

### 2.1 Why WebSocket does not use `http.request`

The client HTTP parser hands over an upgraded connection only at a message boundary, and the bytes
it has already read past the `101` are not recoverable (D44). A WebSocket peer may put the first
frame in the same TCP segment as the handshake response, so reusing `http.request` would drop data
intermittently — the worst kind of bug to test for. WebSocket owns its socket from the first byte:
it writes the request, scans for `\r\n\r\n` with a 16 KiB cap, validates the response, and from
then on parses frames. This also gives it its own close timeout and error semantics.

## 3. Files and interfaces

### 3.1 JavaScript

New files live under `js/lib/` and `js/vendor/`; both are bundled automatically by
`crates/ln-runtime/build.rs` (it collects every file under `js/`, parses it and re-minifies it), so
no build-script edit is needed. The registration points are `crates/ln-modules/src/builtin.rs`
(public builtin names) and `crates/ln-runtime/src/modules.rs` (`builtin_source` arms, including
`internal/*`); the vendored build gets its own arm so the adapter can require it by registry name.
The vendored file is byte-identical to the published build — local edits would be lost on the next
re-vendor and would fork the implementation whose spec coverage is the reason to use it. The build's
minifier drops comments, so the embedded copy carries no header; the release's third-party notices
include `js/vendor/web-streams-polyfill/LICENSE` (WP11), and the source tree keeps the header.

| File | Responsibility | Public? |
|---|---|---|
| `js/lib/stream-web.js` | assembles `node:stream/web` exports from `internal/web/streams.js` and the text/compression streams | `node:stream/web` + globals |
| `js/vendor/web-streams-polyfill/ponyfill.js` | the pinned upstream build (v4.5.1, MIT): `ReadableStream`, `WritableStream`, `TransformStream`, controllers, readers/writers, both strategies, pipe/tee, byte streams and BYOB. Includes the queue and promise helpers this plan no longer owns | no |
| `js/vendor/web-streams-polyfill/README.md` | version, npm integrity, SHA-256, why the ponyfill build, update procedure | no |
| `js/lib/internal/web/streams.js` | adapter: requires the vendored build, checks its export list, and exports the classes unchanged (no local patches) | no |
| `js/lib/internal/web/text-streams.js` | `TextEncoderStream`, `TextDecoderStream` as `TransformStream` subclasses | global |
| `js/lib/internal/web/compression.js` | `CompressionStream`, `DecompressionStream` over `internal/zlib-stream.js` | global |
| `js/lib/internal/web/blob.js` | `Blob`, `File` | global + `node:buffer` |
| `js/lib/internal/web/formdata.js` | `FormData`, multipart serializer and parser, urlencoded serializer | global |
| `js/lib/internal/web/headers.js` | `Headers` list, validation, sorted iteration, `getSetCookie` | global |
| `js/lib/internal/web/body.js` | body extraction, content-type defaults, body stream, consume methods, clone support | no |
| `js/lib/internal/web/request.js` | `Request` constructor, URL/method/signal validation, clone | global |
| `js/lib/internal/web/response.js` | `Response` constructor, statics, clone | global |
| `js/lib/internal/web/fetch-url.js` | URL normalization shared by fetch and WebSocket (fragment, credentials, scheme, default port) | no |
| `js/lib/fetch.js` | `fetch()` and the assembled `Headers`/`Request`/`Response` exports | global |
| `js/lib/internal/ws/handshake.js` | request authoring, key/accept, response validation, extension/subprotocol parsing | no |
| `js/lib/internal/ws/frame.js` | incremental frame parser, serializer, masking, UTF-8 validator, close codes, limits | no |
| `js/lib/internal/ws/permessage-deflate.js` | negotiation parameters, compressed-message encode/decode over `internal/zlib-stream.js` | no |
| `js/lib/websocket.js` | `WebSocket` class, state machine, events, `binaryType`, `bufferedAmount` | global |
| `js/lib/internal/web/events.js` | `MessageEvent`, `CloseEvent`, `ErrorEvent` | global |
| `js/lib/internal/web/stream-interop.js` | `Readable/Writable/Duplex.toWeb`/`fromWeb`; loaded lazily by `stream.js` | no |
| `js/lib/internal/zlib-stream.js` | thin wrapper over the new `host.zlib` stream calls | no |

Existing files that change:

| File | Change |
|---|---|
| `js/lib/buffer.js` | export `Blob`/`File` (lazy require of `internal/web/blob.js` to avoid a load cycle) |
| `js/lib/stream.js` | add `toWeb`/`fromWeb` to `Readable`, `Writable`, `Duplex`; require `internal/web/stream-interop.js` on first use |
| `js/bootstrap.js` | install the new globals after `EventTarget`/`AbortSignal`/`Buffer` exist; skip `fetch`/`WebSocket` when `node-net` was compiled out and the compression streams when `node-zlib` was |
| `js/lib/globals.js` | no API change; `structuredClone`'s unsupported-tag list already names `Blob`/`File`/streams (D90) |
| `crates/ln-modules/src/builtin.rs` | add `stream/web` |
| `crates/ln-runtime/src/modules.rs` | add `stream/web` and the `internal/web/*`, `internal/ws/*`, `internal/zlib-stream` arms |
| `crates/ln-zlib/src/lib.rs` | add `Inflater`/`Deflater` state |
| `crates/ln-runtime/src/host/zlib.rs` | add the stream op family and its id table |

`js/lib/fetch.js` and `js/lib/websocket.js` are reached from the bootstrap as `internal/fetch` and
`internal/websocket`; neither is a public builtin, because Node has no `node:fetch` or
`node:websocket` module. Every `internal/*` file above needs a `builtin_source` arm, including the
ones only the bootstrap requires.

### 3.2 Host interface

```text
host.zlib.init({ mode: "inflate" | "deflate", format: "gzip" | "zlib" | "raw",
                 level?: number, maxOutput: number }) -> id
host.zlib.push(id, bytes) -> Uint8Array          // zero bytes is legal
host.zlib.finish(id) -> Uint8Array
host.zlib.close(id) -> undefined
```

- **Synchronous.** Compression is CPU work on the isolate thread, exactly like the existing
  whole-buffer ops; there is no task, no event, and no completion id.
- **Bounded.** `maxOutput` is per call; `push` returns at most that many bytes and errors
  (`Z_BUF_ERROR`) rather than growing without bound. `fetch` supplies 4 MiB per push and tracks the
  total against the buffering callers' caps (D91).
- **Ids** come from a dedicated per-isolate counter in `HostState`; `close` is idempotent and is
  also called from the isolate teardown path for streams that were dropped. The counter is separate
  from the ops/handles request-id sequence, which exists for completion routing these ids never use.
- **Errors** reuse `ln_zlib`'s mapping: corrupt input is `Z_DATA_ERROR`, truncated input is
  `Z_BUF_ERROR`, over-limit output is `ERR_BUFFER_TOO_LARGE`.

### 3.3 Public JS surface (the names tests pin)

```js
fetch(input, init) -> Promise<Response>
new Headers(init) / new Request(input, init) / new Response(body, init)
new FormData() / new Blob(parts, options) / new File(parts, name, options)

new ReadableStream(source, strategy) / new WritableStream(sink, strategy)
new TransformStream(transformer, writableStrategy, readableStrategy)
new TextEncoderStream() / new TextDecoderStream()
new CompressionStream(format) / new DecompressionStream(format)
ReadableStream.from(iterable)

new WebSocket(url, protocols)
WebSocket.CONNECTING | OPEN | CLOSING | CLOSED
```

`node:stream/web` exports the controllers, readers and writers too, not just the three stream
classes; the module-surface test pins the list against Node. Node also leaks an internal
`ReadableStreamTee` from that module; onde does not reproduce it, and the surface test records that
single exception rather than growing a non-standard export.

## 4. Web Streams

Implemented by the pinned `web-streams-polyfill` 4.5.1 build under `js/vendor/`, adapted by
`js/lib/internal/web/streams.js`; not hand-rolled and not wrapped over Node streams. The reason is
unchanged: `Response.body` must satisfy reader locking, `tee()` for `clone()`, cancellation
propagation and BYOB reads; a wrapper over `Readable` would clone the stream API and still need this
machinery. A vendored spec implementation buys the state machines and their edge cases; the plan
keeps the adapter, the text and compression streams, the interop and the tests. The spike is
[research/web-streams-polyfill-2026-12-01.md](../research/web-streams-polyfill-2026-12-01.md): 44
differential checks produced byte-identical output on Node and onde, and the only deltas against
Node's own implementation are the export list (we add the text/compression classes; `stream/web`
omits Node's leaked `ReadableStreamTee`) and validation message wording (D92).

**WP1 landed 2026-12-01.** `node:stream/web` exports the 13 core classes, `js/bootstrap.js` installs
the five globals lazily (D93), and `test/js/lib/stream-web.test.js` runs the same 25 cases under Node
and onde. Text and compression streams (§4.3), the `toWeb`/`fromWeb` interop (§4.4) and every body
built on these classes are still M11.

### 4.1 What the build provides

- **ReadableStream**: `locked`, `cancel(reason)`, `getReader({ mode })`,
  `pipeTo(dest, options)`, `pipeThrough(transform, options)`, `tee()`, `values({ preventCancel })`,
  `[Symbol.asyncIterator]`.
  - Default controller: `desiredSize`, `enqueue`, `close`, `error`; `start`/`pull`/`cancel` callbacks.
  - Queue: `desiredSize = highWaterMark - queueTotalSize`; the queue and the strategy size functions
    are the polyfill's, not a public surface.
  - `pull` is called only while `desiredSize > 0` and no pull is in flight; `enqueue` fills the
    queue and resolves pending read requests; `close`/`error` settle everything.
- **Byte streams**: `type: "bytes"`, `autoAllocateChunkSize`, `ReadableByteStreamController`,
  `byobRequest`, `ReadableStreamBYOBReader` (`read(view)`), `ReadableStreamBYOBRequest.respond`.
  The default byte-stream high-water mark is 0; `fetch` uses `autoAllocateChunkSize: 64 * 1024`.
  A BYOB read transfers the caller's buffer before the fill: the passed view is always detached
  (even on a partial fill) and the promise resolves with a new view over the bytes actually filled.
- **WritableStream**: `locked`, `abort`, `close`, `getWriter()`; default writer with `closed`,
  `ready`, `desiredSize`, `write`/`close`/`abort`; backpressure via `ready`.
- **TransformStream**: readable/writable pair, `start`/`transform`/`flush`, `readable`/`writable`;
  the default controller `enqueue`, `error`, `terminate`.
- **Piping**: the full `pipeTo` algorithm, including `preventClose`, `preventAbort`,
  `preventCancel`, `signal`, shutdown ordering, and the rule that a destination error aborts the
  source. `pipeThrough` is `pipeTo` plus the readable side.
- **Tee**: both branches see every chunk; slow branches apply backpressure; byte-stream chunks are
  cloned as required (the spec's clone-for-tee rule). Cancel reasons are combined for the source.
- **Locking**: one reader or writer at a time; `releaseLock` rejects pending promises with
  `TypeError`; `cancel`/`close` are idempotent.
- **Async iteration** uses the reader protocol and cancels on early `break` unless
  `preventCancel`.

### 4.2 Cases the integration must pin

The polyfill implements each of these; the spike confirmed parity with Node on this engine. They
stay on the suite's list because a correct class can still be broken at the seams — two different
`ReadableStream` classes between the globals and `stream/web`, a body that is not a byte stream, a
re-vendor that changes a validation message:

1. **Backpressure deadlock.** `pull` must not be called re-entrantly while a pull promise is
   pending; a `pull` that calls `controller.enqueue` synchronously must not recurse forever.
2. **Close vs error races.** A `close()` racing a pending read resolves `{ done: true }`; an
   `error()` rejects it and poisons future reads.
3. **Cancel propagation.** `pipeTo` with a slow source and an aborting destination must cancel the
   source exactly once; `preventCancel` suppresses it.
4. **Tee with a cancelled branch.** One branch cancelling must not cancel the other; the source is
   cancelled only when both cancel, and the source sees the combined reason.
5. **BYOB partial reads.** The caller's view is detached even when the stream fills only part of
   it; the resolved view's `byteLength` is the bytes actually filled, and a 0-byte fill is only a
   close.
6. **Chunk enqueue after close** throws `TypeError`, and the error reaches the reader.

### 4.3 Text and compression streams

- `TextEncoderStream` buffers incomplete surrogate pairs across chunks; `TextDecoderStream` handles
  split UTF-8 sequences with the existing decoder's streaming state, and honours `{ fatal, ignoreBOM }`.
- `CompressionStream`/`DecompressionStream` are `TransformStream`s over the zlib stream host calls.
  `flush()` feeds the remaining input and emits the trailer. `deflate-raw` is `raw` format.
  Decompression rejects corrupt input with `TypeError` and a cause from `ln_zlib`.

### 4.4 Interop with `node:stream`

- `Readable.toWeb(nodeReadable)`: a byte stream that subscribes to `data`, calls `pause()` when the
  queue is over the high-water mark, resumes on pull, and maps `end`/`error`/`destroy` to
  `close()`/`error()`/`cancel()`.
- `Readable.fromWeb(webStream)`: a `Readable` whose `_read` calls `reader.read()` and pushes the
  chunk, mapping cancellation to `reader.cancel()`.
- `Writable.toWeb`/`fromWeb`, `Duplex.toWeb`/`fromWeb`: the same contract per side.
- The interop module is required lazily from `stream.js` so `node:stream` does not pay for the web
  streams implementation at load time.

## 5. Blob, File and FormData

### 5.1 Blob

- Constructor: parts are `Blob`, `Buffer`/`Uint8Array`/`ArrayBuffer`/`DataView`, or string
  (UTF-8); `options.type` is normalized (`String`, lowercased, ASCII printable only, empty when
  invalid). The constructor copies the parts into one byte sequence; `slice()` shares it and copies
  nothing.
- `size`, `type`, `slice(start, end, type)`, `text()`, `arrayBuffer()`, `bytes()`, `stream()`,
  `Symbol.toStringTag = "Blob"`.
- `stream()` returns a byte `ReadableStream` whose `pull` emits 64 KiB slices, so a large Blob is
  not materialized a second time.
- No file backing, no `Blob` URL registry. `buffer.resolveObjectURL` is absent (D90).
- `File extends Blob`: `name`, `lastModified` (default `Date.now()`), `Symbol.toStringTag = "File"`.
- `node:buffer` exports `Blob` and `File`; existing `Buffer` behaviour is untouched.

### 5.2 FormData

- Ordered list of `[name, value]` where value is a string or `File`.
- `append(name, value, filename)`, `set`, `get`, `getAll`, `has`, `delete`, `entries`, `keys`,
  `values`, `forEach`, `[Symbol.iterator]`; names/values converted per WebIDL (symbols throw).
- Multipart serialization: a `Blob`-backed body plus `content-type: multipart/form-data;
  boundary=----onde-formdata-<16 hex>`. CR/LF in names and filenames is escaped per the HTML
  algorithm. Non-File values become fields; File values carry `filename`.
- URL-encoded serialization for `application/x-www-form-urlencoded` request bodies.
- `Response.formData()` parses both `multipart/form-data` (including quoted boundaries, filename,
  `Content-Type` per part) and `application/x-www-form-urlencoded`; any other type throws
  `TypeError`. Parsing is bounded (default 16 MiB of body; the body is buffered for parsing).

## 6. Headers, Body, Request, Response

### 6.1 Headers

- Internal list of `[lowercased name, value]` preserving insertion order for `get`/`has` dedup;
  iteration returns a **sorted** list (Node's order) with `set-cookie` repeated.
- Name validation: RFC 9110 token; value validation: no CR/LF/NUL, trimmed OWS, `String` conversion.
  Errors match Node's `Headers` shape — `TypeError: Headers.append: "<value>" is an invalid header
  name/value.` with no `code` — recorded in the oracle. The `internal/http.js` validators are not
  reused: their messages and codes belong to `http`, and Node's `Headers` does not carry them.
- `append`, `delete`, `get`, `getSetCookie`, `has`, `set`, `forEach(value, name, headers)`,
  `entries`/`keys`/`values`, `[Symbol.iterator]`.
- Guards are internal: a `Headers` owned by a `Request` rejects invalid names/values the same way;
  onde does not implement browser forbidden-header lists, matching Node.

### 6.2 Body mixin

- Body sources: `null`, string, `URLSearchParams`, `Blob`/`File`, `Buffer`/`TypedArray`/
  `DataView`/`ArrayBuffer`, `FormData`, `ReadableStream`.
- A stream body requires `duplex: "half"` at `Request` construction (`TypeError` otherwise).
- Content-type defaults: string → `text/plain;charset=UTF-8`; `URLSearchParams` →
  `application/x-www-form-urlencoded;charset=UTF-8`; `Blob` → its type when non-empty; `FormData` →
  the generated multipart type. An explicitly supplied `content-type` always wins.
- `body` is a web `ReadableStream` wrapping the source; `bodyUsed` flips on first consume;
  `arrayBuffer()`, `bytes()`, `text()`, `json()`, `blob()`, `formData()` settle per spec and reject
  on a broken body. `clone()` tees the body and throws if `bodyUsed`.
- A `Buffer` body is copied into a plain `Uint8Array` view for the stream, so later mutation of the
  caller's buffer cannot change bytes already handed to the transport.

### 6.3 Request

- `new Request(input, init)`: input is a string, `URL`, or `Request`; `init` overrides fields.
- URL normalization: parse with `js/lib/url.js`; strip the fragment at request time; elide the
  default port; reject non-http(s) only in `fetch` (matching Node, whose `Request` accepts other
  schemes).
- Method: `GET` when absent; standard methods normalized to uppercase; a body with `GET`/`HEAD`
  throws `TypeError`.
- Fields: `url`, `method`, `headers`, `body`, `bodyUsed`, `destination`, `referrer`,
  `referrerPolicy`, `mode`, `credentials`, `cache`, `redirect`, `integrity`, `keepalive`, `signal`,
  `duplex`, `clone()`.
- `signal` must be an `AbortSignal`; a `Request` records it, and `fetch` aborts the transport when
  it fires.
- `clone()` tees the body; cloning a used body throws.

### 6.4 Response

- `new Response(body, init)`: `status` defaults 200, must be 200–599 (`RangeError`); `statusText`
  must be a valid reason phrase; `headers` from init.
- Null-body statuses (`101`, `204`, `205`, `304`) reject a non-null body (`TypeError`).
- Fields: `type` (`"default"`, `"basic"`, `"error"`), `url`, `redirected`, `status`, `statusText`,
  `ok`, `headers`, `body`, `bodyUsed`, `clone()`, body mixin.
- Statics: `Response.error()`, `Response.redirect(url, status)`, `Response.json(data, init)`.

## 7. fetch

### 7.1 Algorithm

1. Build a `Request`; validate the URL (http/https only). A bad scheme or unparsable URL rejects
   with `TypeError("fetch failed")` and a cause, not a synchronous throw.
2. Choose `http` or `https` from the scheme and a dedicated agent (§7.3). An `https:` URL in a build
   without `node-tls` rejects with `TypeError("fetch failed")` and a cause whose code is
   `ERR_TLS_UNAVAILABLE`, naming the feature.
3. Compute headers: user headers plus the Node defaults from §0 when absent. `host` is derived from
   the URL; `connection: keep-alive`; `accept: */*`; `accept-language: *`; `sec-fetch-mode: cors`;
   `user-agent: node`; `accept-encoding: gzip, deflate` when the build has zlib (else `identity`).
4. Send the body: buffered bodies use `content-length`; stream bodies use chunked encoding and
   `duplex: "half"`. The request body's reader is pulled only while the socket accepts writes.
5. On `response`: apply the redirect rules (§7.2) or build a `Response`. The response body is a
   byte `ReadableStream` fed by `IncomingMessage`; decompression wraps it when
   `content-encoding` names `gzip`/`deflate` (case-insensitive, comma lists applied in reverse).
   Headers pass through unchanged, including `content-encoding` and `content-length`, as Node does.
6. Abort: a signal listener destroys the request with the abort reason; if the response exists, its
   body errors with the same `AbortError`; the fetch promise rejects with `AbortError` when it is
   still pending.
7. Errors: any transport/protocol failure becomes `TypeError("fetch failed", { cause })`. HTTP
   status codes never reject.
8. `integrity`: when non-empty, buffer the decoded body (up to the 256 MiB integrity cap, D91),
   verify the strongest supported digest (`sha256`/`sha384`/`sha512`), then resolve; a mismatch
   rejects with `TypeError("fetch failed")` and cause "integrity mismatch", matching the oracle.
9. `dispatcher` present and not `undefined` rejects with `TypeError` (D87); `keepalive`,
   `credentials`, `cache`, `mode`, `referrer`, `referrerPolicy` are accepted and have no transport
   effect, as in Node.

### 7.2 Redirects

| Status | Method/body handling | Notes |
|---|---|---|
| 301, 302 | `POST` becomes `GET`, body dropped; other methods keep method and body, and a stream body that has already started rejects | matches fetch/undici |
| 303 | any method except `HEAD` becomes `GET`, body dropped | |
| 307, 308 | method and body preserved; a stream body that has started cannot be replayed → reject | |
| 300, 304, 305, 306 | not followed | |

- `Location` is resolved against the current URL; the fragment of the original request is carried
  per spec.
- At most 20 redirects; a loop or overflow rejects with `TypeError("fetch failed")`.
- Each hop re-checks the permission policy for its host/port (no new capability, but the check runs
  again because each hop opens a new connection).
- `redirect: "manual"` returns the 30x response with `type: "basic"` (oracle, not spec);
  `redirect: "error"` rejects.
- A redirect to a non-http(s) scheme rejects.

### 7.3 Agents and connection reuse

- Two process-wide agents: `http` and `https`, `keepAlive: true`, `maxSockets: 128`,
  `keepAliveTimeout: 4000`, `scheduling: "lifo"`. They are internal (not exposed), so user changes
  to `http.globalAgent` do not affect fetch and vice versa.
- Sequential fetches to the same origin reuse one socket; the test server counts connections.
- `Connection: close` from the peer closes the socket; the agent discards it and reconnects.
- No proxy selection: `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` are not read (D87).

### 7.4 Bodies and limits

- Response body chunks are whatever `IncomingMessage` delivers (up to 64 KiB); the stream emits
  them as they arrive. `autoAllocateChunkSize` is 64 KiB, so a BYOB reader never waits for the next
  chunk boundary longer than the socket does.
- Upload streams are read one chunk at a time; the socket's `false` return pauses the reader until
  `drain`.
- A response with `content-encoding` is decoded incrementally; a truncated or corrupt stream errors
  the body with `TypeError` and a `Z_DATA_ERROR`/`Z_BUF_ERROR` cause.
- Body cancellation destroys the request/socket so the server sees the disconnect.
- A streamed body is never accumulated by the transport; backpressure is the memory bound. Only the
  two opt-in buffering paths are capped: `integrity` verification (256 MiB) and
  `Response.formData()` parsing (16 MiB, §5.2). Exceeding either errors with `TypeError` and an
  `ERR_BUFFER_TOO_LARGE` cause (D91). `text()`, `arrayBuffer()`, `bytes()`, `blob()` and `json()`
  buffer because the caller asked for the whole body, exactly as in Node.

## 8. WebSocket

### 8.1 Constructor and state

- `new WebSocket(url, protocols)`:
  - URL: absolute `ws:`/`wss:` only; a relative or other-scheme URL throws `SyntaxError`; a
    fragment throws `SyntaxError`; `wss:` needs TLS.
  - `protocols`: string or array of strings; duplicates/empty/invalid tokens throw `SyntaxError`.
  - State starts `CONNECTING` (0), constants on the constructor and prototype.
  - `url` is the serialized URL (fragment removed); `protocol`/`extensions` are `""` until open.
  - The constructor starts connecting immediately, but every event is dispatched asynchronously, so
    handlers assigned right after construction still observe `open`; otherwise `onopen` would be
    easy to miss.
- Properties: `readyState`, `url`, `protocol`, `extensions`, `binaryType`, `bufferedAmount`,
  `onopen`/`onmessage`/`onerror`/`onclose`, plus `addEventListener` from `EventTarget`.
- Methods: `send(data)`, `close(code, reason)`.

### 8.2 Handshake

- TCP/TLS connect with `net.connect`/`tls.connect` (servername = host, default verification).
- Request:
  ```text
  GET <path?query> HTTP/1.1
  Host: <host[:port]>
  Connection: Upgrade
  Upgrade: websocket
  Sec-WebSocket-Key: <base64 of 16 random bytes>
  Sec-WebSocket-Version: 13
  Sec-WebSocket-Protocol: <list>            (only when offered)
  Sec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover
  Accept: */*
  Accept-Language: *
  Sec-Fetch-Mode: websocket
  User-Agent: node
  Pragma: no-cache
  Cache-Control: no-cache
  Accept-Encoding: gzip, deflate
  ```
- Response: read until `\r\n\r\n` (16 KiB cap), parse status line and headers; require `101`,
  `Connection` contains `upgrade`, `Upgrade` is `websocket`, `Sec-WebSocket-Accept` equals
  `base64(SHA1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))`; reject a body-bearing response.
  - If protocols were offered, the response must select one of them; otherwise the handshake fails.
  - `Sec-WebSocket-Extensions`: only `permessage-deflate` is considered. Unknown offers are
    ignored; a response that selects an unknown extension, or a parameter the client cannot honour,
    fails the handshake (RFC 7692 requires failing, not silently ignoring).
- Handshake failures dispatch `error` then `close` (`code: 1006`, `wasClean: false`) and destroy
  the socket. A handshake that has not completed within 10 s fails the same way. No redirects (a
  `3xx` is a failure).

### 8.3 Frames

- Parser: incremental over a growing buffer with a header stage and a payload stage; 64-bit lengths
  are read as BigInt and rejected above the 128 MiB cap (`close 1009`). Server-to-client frames
  must be unmasked; a masked server frame is `close 1002`.
- `RSV1` is allowed only on the first frame of a message when `permessage-deflate` was negotiated;
  any other reserved bit is `close 1002`.
- Opcodes: text (1), binary (2), continuation (0), close (8), ping (9), pong (10); anything else is
  `close 1002`. Control frames must be FIN and ≤ 125 bytes (`close 1002`).
- Fragmentation: a message accumulates until FIN; a new data opcode while a message is open is
  `close 1002`; the fragment count is capped at 131 072 (`close 1009`).
- Text: incremental UTF-8 validation (a small DFA over the accumulated bytes); invalid input closes
  with 1007. Validation happens per message, before `message` is dispatched.
- Masking (client → server): four random bytes per frame from `crypto.randomBytes`; XOR in 32-bit
  words over `Uint32Array` views, remainder byte-wise.
- Serializer: one frame per `send()`; large messages are single frames (no fragmentation), which is
  what undici does.
- Close: payload is a 2-byte code plus UTF-8 reason (≤ 123 bytes). Valid sendable codes are 1000,
  1001, 1002, 1003, 1007–1014 and 3000–4999; 1004/1005/1006/1015 are rejected. `close()` while
  `CONNECTING` moves to `CLOSING` and aborts the handshake; while `CLOSING`/`CLOSED` it is a no-op.
  `send()` while `CONNECTING` throws `InvalidStateError`. The peer's close is echoed, then the socket
  is ended; if the peer does not finish within 1 s, the socket is destroyed and `wasClean` is false.

### 8.4 permessage-deflate

- The offer prefers no context takeover (§8.2). The response's parameters are parsed; if the server
  declines both, the connection keeps DEFLATE state across messages; if it accepts, state is reset
  per message. Both paths are supported, so a server that ignores the offer still interoperates.
- Compressed messages: append `0x00 0x00 0xff 0xff` before inflating a message; strip the same
  four bytes when the deflater ends a message with `Z_SYNC_FLUSH`. Control frames are never
  compressed.
- RSV1 marks the first frame of a compressed message; continuation frames inherit it.
- A decompression failure closes with 1002 (protocol error) or 1007 (invalid text), never silently.

### 8.5 Events and binary data

- `open` is a plain `Event`; `message` is a `MessageEvent` with `data` (string, `Blob`, or
  `ArrayBuffer` per `binaryType`), `origin`, `lastEventId: ""`, `source: null`, `ports: []`.
- `binaryType` accepts only `"blob"` and `"arraybuffer"`; other assignments are ignored (oracle).
- `error` is an `ErrorEvent` with `message`, `error`, `filename: ""`, `lineno: 0`, `colno: 0`;
  `close` is a `CloseEvent` with `code`, `reason`, `wasClean`.
- `bufferedAmount` counts application payload bytes queued but not yet written, excluding masking
  and frame overhead (undici's contract; tests pin the approximation).
- `send` accepts string, `Blob`, `ArrayBuffer`, `TypedArray`, `DataView`; other values are converted
  to a string (`send(123)` sends `"123"`, as the spec's DOMString conversion). `send` while
  `CONNECTING` throws `InvalidStateError`; after `close()` it silently increments nothing.
- Limits match undici: 128 MiB message, 131 072 fragments, 16 KiB handshake head. The 128 MiB cap
  is a hard failure (`close 1009`), measured and tested.

## 9. Streaming zlib (Rust)

### 9.1 `ln-zlib`

```rust
pub enum Format { Gzip, Zlib, Raw }

pub struct Inflater { state: flate2::Decompress, wrapper: Wrapper, max_output: usize, done: bool }
impl Inflater {
    pub fn new(format: Format, max_output: usize) -> Self;
    pub fn update(&mut self, input: &[u8]) -> Result<Vec<u8>, NodeError>;
    pub fn finish(&mut self) -> Result<Vec<u8>, NodeError>; // drains, validates trailer
}

pub struct Deflater { state: flate2::Compress, wrapper: Wrapper, level: Compression, max_output: usize }
impl Deflater {
    pub fn new(format: Format, level: u32, max_output: usize) -> Self;
    pub fn update(&mut self, input: &[u8], flush: Flush) -> Result<Vec<u8>, NodeError>;
    pub fn finish(&mut self) -> Result<Vec<u8>, NodeError>;
}
```

**gzip framing is ours, because the backend cannot do it.** `ln-zlib` pins flate2 with
`default-features = false, features = ["rust_backend"]`; `Decompress::new_gzip` and
`Compress::new_gzip` are gated on flate2's `any_zlib` feature, so they do not exist in this build.
The plan therefore uses a `Wrapper`:

| Format | Deflate state | Wrapper |
|---|---|---|
| `Raw` | `Decompress::new(false)` / `Compress::new(level, false)` | none |
| `Zlib` | `Decompress::new(true)` / `Compress::new(level, true)` | the zlib header/adler32, via flate2 |
| `Gzip` | `Decompress::new(false)` / `Compress::new(level, false)` | a gzip state: 10-byte header (with `FEXTRA`/`FNAME`/`FCOMMENT`/`FHCRC` skipped correctly across chunk boundaries), raw DEFLATE body, then CRC32 (via `flate2::Crc`) and ISIZE; the deflater writes a fixed header (MTIME 0, OS 255) and appends the trailer |

- `update` loops on `Decompress::decompress`/`Compress::compress` until the input is consumed or the
  output limit is reached; a full output buffer means "call again", not an error, so the host op
  returns the chunk and the JS wrapper calls again. The wrapper state is advanced before and after
  the DEFLATE state, so a header split across two pushes behaves the same as one push.
- `finish` uses `FlushDecompress::Finish` / `FlushCompress::Finish`, finalizes the trailer, and maps
  a short stream to `Z_BUF_ERROR` and a CRC/length mismatch to `Z_DATA_ERROR`.
- Concatenated gzip members are decoded as a continuation: after a trailer the next header starts a
  new member. `fetch` may receive them from a proxy; a test covers the boundary.
- No clock, no I/O, no tokio: the crate stays engine-free and testable with byte fixtures
  (round trip, truncation, corruption, concatenated members, empty input, a split at every header
  and trailer byte).

### 9.2 Host ops

- `host.zlib` object with `init`/`push`/`finish`/`close`; state lives in a `HashMap<u64, Stream>` in
  `HostState`, keyed by the dedicated counter described in §3.2.
- `init` validates `mode`/`format`/`level`/`maxOutput` with the same `args` helpers as `run`;
  unknown ids are `ERR_INVALID_ARG_VALUE`, and double-close is a no-op.
- The ops are gated with the rest of `node-zlib`; a build without the feature has no
  `internal/zlib-stream` module, and `fetch` sends `accept-encoding: identity`.
- The privileged host inventory (`test/perm/cases/inventory.js`) gains `zlib`; the permission suite
  fails until the new surface is classified, which is the guard working as intended.

### 9.3 JavaScript wrapper

`js/lib/internal/zlib-stream.js` exposes `createInflater(format, maxOutput)` and
`createDeflater(format, level, maxOutput)` with `push(bytes)`, `finish()`, `close()` and a finalizer
that closes on GC when available (`FinalizationRegistry` is unreliable in 0.17; the object also
closes on isolate teardown through the host table). The wrapper coalesces output chunks into
`Uint8Array`s without copying twice.

## 10. Installation, features, async context, permissions

### 10.1 Globals

Installed by `js/bootstrap.js` after `EventTarget`, `AbortSignal`, `DOMException`, `Buffer` and
`process` exist, in this order:

1. Web Streams classes and strategies.
2. `Blob`, `File`, `FormData`.
3. `Headers`, `Request`, `Response`, `fetch`.
4. `TextEncoderStream`, `TextDecoderStream`, `CompressionStream`, `DecompressionStream`.
5. `MessageEvent`, `CloseEvent`, `ErrorEvent`, `WebSocket`.

**Lazy groups.** Groups 1 and 3–5 are installed as accessor properties that load their module on the
first read; group 2 is installed eagerly. Group 1 landed on 2026-12-01; the transport and event
groups follow when their modules do. The reason is measured: the vendored polyfill is 71,716
bytes and costs ≈3.3 ms to compile and run in a release build
([research note](../research/web-streams-polyfill-2026-12-01.md) §4), so an eager `ReadableStream`
global would spend the whole +0.5 ms cold-start budget before the program does anything. The
accessor carries a setter that replaces it with a data property, so assignment behaves like Node's
writable field. Node installs eager, non-enumerable data properties; the accessor is non-enumerable
too, so only the accessor-vs-data shape differs (D93), asserted in `test/js/lib/surface.test.js`. A program that never touches the web platform pays
nothing; the first access pays the load once, and the module cache makes every later access free.
The polyfill captures `globalThis.DOMException` (and the promise helpers) when its module is
evaluated, so the adapter must never be evaluated before `globals.js`; the lazy accessors and the
bootstrap order both guarantee that. A future eager load would have to keep the order.

`Blob`, `File` and `FormData` are small and do not need the stream classes until `Blob.stream()` or
a body is constructed, so they keep Node's eager data properties; `blob.js` loads the stream module
inside `stream()`.

The transport group is only installed when the build has it: the bootstrap reads `process.features`
(`net`, `tls`, `zlib`) before installing the accessors, so a build without a capability has no
`fetch`/`WebSocket`/compression property at all and `typeof fetch === "undefined"` stays true
(reading a getter would not help: `typeof` invokes it). `require("internal/fetch")` throwing stays
the backstop if a build fact and a module disagree. The Web Streams classes, `Blob`/`File` and
`FormData` are pure JavaScript and remain in every build. `wss:` without `node-tls` throws
`ERR_TLS_UNAVAILABLE` at construction, naming the feature, because `ws:` still works and a
half-available global is better than a silent failure at connect time.

**Cold start.** WP9 measures the release delta against the M7 baseline, with the gates unchanged:
≤ +0.5 ms and ≤ +150 KiB of compressed bootstrap. The lazy group adds only a small accessor closure
to boot, so the gate should hold with margin. WP9 records the first-use cost (≈3 ms for the streams
group; fetch and WebSocket separately) in §17 instead of gating it.

### 10.2 Features

| Build | fetch | WebSocket | `stream/web` | Body decode | Compression streams |
|---|---|---|---|---|---|
| default (net+tls+zlib) | yes | `ws:` and `wss:` | yes | gzip, deflate | yes |
| `node-net` only (no tls/zlib) | yes, http only | `ws:`; `wss:` throws `ERR_TLS_UNAVAILABLE` | yes | identity only | no (globals absent) |
| `node-tls` only | yes | both | yes | identity only (no zlib) | no (globals absent) |
| minimal | no global | no global | yes (pure JavaScript) | — | no |

- `fetch` and `WebSocket` have no separate Cargo feature; they belong to the `node-net` layer, so
  the feature matrix grows no new flag and no partial dependency graph.
- `stream/web` is pure JavaScript with no transport dependency, so it is present in every build,
  like `node:stream`.
- Decompression and `CompressionStream`/`DecompressionStream` need `node-zlib`. Without it, fetch
  sends `accept-encoding: identity`, a compressed response reaches the caller undecoded (the
  `content-encoding` header is the caller's signal), and the two compression globals are absent.
- `wss:` without `node-tls` throws at construction with code `ERR_TLS_UNAVAILABLE` and a message
  naming the feature; `ws:` still works. This gate exists only in onde's feature builds and is
  asserted in `test/features/run.sh`.

### 10.3 Async context

- No new async resource ids in M11 (D89). A fetch or WebSocket callback runs in the context of the
  dispatcher that started it; `AsyncLocalStorage` therefore survives `await fetch(...)` because the
  promise reaction, not the socket, carries the store.
- Tests: ALS store visible in `then` after `fetch`, in a `message` listener, and in a `close`
  listener; `executionAsyncId` inside those listeners equals the dispatching id; no `init` for
  `FETCH`/`WEBSOCKET`.
- Revisit when D57 is lifted (per-socket resources); the fetch/ws ids are then one line each.

### 10.4 Permissions

- No new capability. A fetch to a host needs `net.connect` for that host:port; a WebSocket needs the
  same, for `ws:` (plain) and `wss:` (TLS). DNS names are checked before resolution, as D80 states.
- Redirects re-check each hop; a denied hop destroys the request and rejects with `TypeError` whose
  cause is the `ERR_ACCESS_DENIED` error.
- Tests: grant/deny for both APIs, redirect to a denied host, `wss:` denial, and `process.permission.has`
  used ahead of a request.
- Build a policy file that grants one origin and prove a second origin is denied; no capability
  widening is possible through fetch options.

## 11. Test plan

The project's rule (compat §5) is that a module is only supported when it has a differential JS
suite, a conformance case, and every gap has a divergence with a test. M11 follows it.

### 11.1 Suites

| Suite | Cases (target) | Runs under | What it proves |
|---|---|---|---|
| `test/js/lib/stream-web.test.js` | 60 | Node + onde | the integrated surface: constructors, strategies, backpressure, locking, pipe/tee, BYOB, text/compression streams, async iteration, the six §4.2 seams, and D92's message list. The class state machines are upstream's, so the suite does not re-test every spec clause |
| `test/js/lib/stream-interop.test.js` | 30 | Node + onde | `toWeb`/`fromWeb` in both directions, errors, cancellation |
| `test/js/lib/blob-formdata.test.js` | 45 | Node + onde | parts/types/slice/stream, iterator order, multipart round trip, urlencoded |
| `test/js/lib/fetch.test.js` | 80 | Node + onde | methods, headers, all body types, status/redirect matrix, abort, integrity, errors, clone, 204/304, decompression, connection reuse |
| `test/js/lib/websocket.test.js` | 70 | Node + onde | handshake, subprotocol, text/binary, fragmentation, ping/pong, close codes, deflate, binaryType, limits |
| `test/js/lib/web-events.test.js` | 15 | Node + onde | `MessageEvent`/`CloseEvent`/`ErrorEvent` shapes |
| `test/js/lib/*.oracle.js` | 40 | Node only | recorded shapes and messages: request defaults, header order, redirect manual, abort, error text, FormData encoding, WS handshake offer |
| `crates/ln-zlib/tests/stream.rs` | 25 | `cargo test` | round trip, truncation, corruption, bad CRC, concatenated gzip members, a split at every header/trailer byte, `maxOutput` overflow |

The same suite pins the vendor: the SHA-256 of `js/vendor/web-streams-polyfill/ponyfill.js` equals the one in its `README.md`, the vendored build exports exactly the 13 upstream classes, and nothing under `js/vendor/` carries a local edit (a re-vendor is a byte-for-byte replacement).

### 11.2 Conformance corpus

- `test/conformance/fetch/` — ~25 cases: status codes, header echoing, redirect chains and method
  rewriting, gzip, chunked, 204/304, abort, integrity mismatch, error cause. Each case starts the
  fixture server on `127.0.0.1:0` and prints only stable values (status, booleans, body text,
  normalized header names), never ports, dates or boundaries.
- `test/conformance/websocket/` — ~20 cases: echo, binary, fragmentation, ping/pong, close
  handshake, subprotocol, compressor on/off, invalid UTF-8, oversize. The fixture server is
  deterministic and prints nothing.
- `RUN=node ./test/conformance/run.sh` must stay green, and `REGEN=1 RUN=node` must not change the
  expected files.

### 11.3 Permissions, features, interop

- `test/perm/cases/fetch.js` and `test/perm/cases/websocket.js` (grant, denial, redirect hop,
  DNS-name-before-resolution), wired into `test/perm/run.sh` like the existing inventory case.
- `test/features/run.sh`: add assertions for the four rows in §10.2 (no globals in minimal; `ws:`
  works and `wss:` names the feature without tls; identity encoding without zlib; `stream/web`
  present everywhere).
- `test/net/ws-interop.sh`: onde client ↔ Node fixture server and Node client ↔ onde fixture server,
  1 000 messages each, 100 connections, binary and text, close codes. Fetch interop uses the same
  fixture pair with a 10 MB body.
- `test/net/run.sh` gains a `ws` check that runs the interop script and prints one `SUMMARY:` line.

### 11.4 Benchmarks and soak

- Cold start: `test/net/coldstart.js` gains expressions `typeof fetch`, `typeof WebSocket`, and a
  no-op fetch path; release build, median of 25.
- Fetch throughput: 10 MB local response, compared with `http.get` streaming and with Node's fetch
  on the same machine; gate ≥ 50% of Node and ≥ 80% of onde's raw `http.get`.
- WebSocket: 64-byte echo round trips (≥ 50k/s) and 1 MiB messages (≥ 25 MB/s) on loopback; gate
  recorded per machine, with the Rust-helper escalation if missed.
- RSS/fd: 1 000 sequential fetches and 100 WebSocket connections; RSS growth ≤ 5% and fd count flat
  after close (extends `test/net/fdleak.sh`).

### 11.5 Determinism rules

- Fixtures bind `127.0.0.1:0`; expected files never contain the port, the date, or a generated
  boundary.
- Randomized masking keys and WebSocket keys are not printed; tests assert lengths and shapes.
- Timing-sensitive cases (`close` races, abort) use generous deadlines and assert the final state,
  not the schedule.
- Cases that allocate hundreds of megabytes (the 256 MiB integrity cap, the 16 MiB `formData()`
  limit) run only with `ONDE_SLOW_TESTS=1`; the default suite stays inside its time budget.

## 12. Fixtures

### 12.1 `test/fixtures/fetch-server.js`

Runtime-agnostic (`node:http` and `node:crypto` only), starts on `127.0.0.1:0`, routes:

| Route | Behaviour |
|---|---|
| `/echo` | 200 JSON of method, path, headers, body length and sha256 |
| `/text`, `/json`, `/bytes`, `/empty` | body variants |
| `/status/<n>` | that status with an empty body |
| `/redirect/<n>` | `n` hops to `/text` (max 25) |
| `/redirect-to?url=` | external redirect target |
| `/gzip`, `/deflate` | compressed body with the matching header |
| `/chunked` | three writes 20 ms apart |
| `/slow` | body after 5 s, for abort |
| `/form` | echoes the multipart parse result |
| `/set-cookie` | two `set-cookie` headers |
| `/close` | destroys the socket mid-body |
| `/big?mb=` | `mb` MiB of zero bytes |

### 12.2 `test/fixtures/ws-server.js`

Runtime-agnostic (`node:http` upgrade + `node:crypto`), modes selected by query or argv:

| Mode | Behaviour |
|---|---|
| `echo` | echoes text and binary messages, one frame per message |
| `fragment` | sends a message in 3 fragments, with a ping between them |
| `close` | closes with a configurable code/reason |
| `ping` | sends a ping, expects a pong, then closes 1000 |
| `protocol` | selects the first offered subprotocol, or none |
| `deflate` | negotiates `permessage-deflate` with configurable parameters (takeover on/off) |
| `bad-accept` | sends a wrong `Sec-WebSocket-Accept` (handshake failure) |
| `slow` | stalls before the handshake response (timeout case) |

Both fixtures run under Node and onde; that is what makes `onde ↔ node` interop a real test rather
than a self-test.

## 13. Work packages and exit criteria

### 13.1 Work packages

| WP | Work | Files | Est. | Depends on |
|---|---|---|---|---|
| 0 | Skeleton, fixtures, registration seams, benchmark harness hooks | `test/fixtures/*`, `builtin.rs`, `modules.rs`, `bootstrap.js` | 2 d | M9 |
| 1 | Web Streams: vendor the pinned polyfill, adapter, `stream/web` surface, lazy global accessors — **landed 2026-12-01** | `js/vendor/web-streams-polyfill/*`, `internal/web/streams.js`, `stream-web.js` | 2 d | WP0 |
| 2 | Stream extras over the vendored classes: text streams, compression streams, `toWeb`/`fromWeb` — **landed 2026-12-08** | `text-streams.js`, `compression.js`, `stream-interop.js`, `stream.js` | 3 d | WP1, WP6 |
| 3 | Blob/File/FormData and `node:buffer` exports — **landed 2026-12-08** | `blob.js`, `formdata.js`, `buffer.js` | 4 d | WP1 |
| 4 | Headers, Body, Request, Response — **landed 2026-12-08** | `headers.js`, `body.js`, `request.js`, `response.js` | 5 d | WP1, WP3 |
| 5 | fetch transport: request, redirects, abort, errors, agents, integrity — **landed 2026-12-08** | `fetch.js`, `internal/web/fetch-url.js` | 6 d | WP4, WP6 |
| 6 | Streaming zlib: `Inflater`/`Deflater` incl. gzip framing, host ops, JS wrapper — **landed 2026-12-08** | `ln-zlib`, `ln-zlib/tests/stream.rs`, `host/zlib.rs`, `internal/zlib-stream.js` | 5 d | — |
| 7 | WebSocket handshake and frame codec, UTF-8, close, limits | `internal/ws/handshake.js`, `frame.js`, `websocket.js` | 7 d | WP3 |
| 8 | permessage-deflate, events, binary data, hardening | `permessage-deflate.js`, `internal/web/events.js` | 3 d | WP7, WP6 |
| 9 | Globals, features, lazy accessors, async-context and permission tests | `bootstrap.js`, `surface.test.js`, `test/perm/*`, `test/features/run.sh` | 2 d | WP4, WP8 |
| 10 | Tests: JS suites, conformance corpus, interop, bench, soak | `test/**` | 7 d | WP1–WP9 |
| 11 | Docs: ADR, plan outcome, roadmap, compat, README, internals; milestone review | `docs/**` | 2 d | WP10 |

Total ≈ 48 engineering days ≈ **9–10 eng-weeks** with review, inside the roadmap's 10-week
estimate. WP1 is six days shorter than the hand-rolled plan because the stream state machines are
vendored. WP1, WP3, WP6 and WP7 can run in parallel; WP5 and WP10 are the long poles.

### 13.2 Milestone exit criteria

1. Every name in §1.1 exists in a default build and passes a `typeof`/`instanceof` surface test.
2. `./test/js/run.sh` is green under Node and onde for every new suite; `./test/run.sh` is green.
3. `./test/conformance/run.sh` and `RUN=node ./test/conformance/run.sh` are green with the new
   suites; `REGEN=1 RUN=node` reproduces the committed expectations byte-for-byte.
4. Permission tests prove grant, denial, redirect-hop denial and name-before-DNS for both APIs; no
   new capability exists.
5. The feature matrix in §10.2 is asserted by `test/features/run.sh`; a `--no-default-features` build
   defines no `fetch`/`WebSocket`/compression global, and `stream/web` plus `Blob`/`FormData` are
   present in every build.
6. Cold start stays inside the M7 envelope (≤ 15 ms release) and the delta is recorded.
7. The performance gates in §11.4 are met or the miss is recorded in §17 with the fallback taken.
8. Interop passes in both directions (onde client ↔ Node server, Node client ↔ onde server) for
   fetch and WebSocket.
9. No new Cargo feature and no new C dependency; `cargo deny`, `cargo clippy -D warnings`,
   `oxlint` and `oxfmt` are clean; binary-size delta is measured and recorded.
10. Docs are updated: ADR-0013 accepted, this plan's §17 filled, roadmap M11 row and entry,
    compat rows for every global/module and D87–D93, README status/box, internals inventory.
11. The M9 corpus conventions are untouched: new cases use the same runner and `.expected` format,
    and `test/run.sh --list` shows the new work under existing suites.

### 13.3 Work-package acceptance

A WP is done when its row below is true, not when its code exists. Each row names the artifact a
reviewer runs or reads.

| WP | Done when |
|---|---|
| 0 | both fixtures start under Node and onde and answer one request/message; `cargo build` passes with the new `builtin_source` arms; the benchmark hooks print a baseline line |
| 1 | the vendored file's SHA-256 matches its `README.md`; `stream/web` exports the 13 upstream classes plus the four text/compression classes; the probe in `test/js/spikes/` reproduces the research note's table against the bundled artifact; `test/js/lib/stream-web.test.js` is green under both runtimes, including the six §4.2 seams and BYOB; no unhandled rejection is reported |
| 2 | `toWeb`/`fromWeb` round trips both directions; text/compression streams pass; `node:stream` load time is unchanged within the harness noise |
| 3 | Blob/File/FormData suite green; `node:buffer` exports both; multipart round trip matches the Node oracle's fields |
| 4 | `Request`/`Response` defaults and null-body statuses match the oracle; `clone()`/`bodyUsed` cases pass; `Headers` validation messages match the recorded Node text (no `code`) |
| 5 | the redirect matrix, abort, error-cause, integrity, decompression and connection-reuse cases pass; a denied host rejects with the `ERR_ACCESS_DENIED` cause |
| 6 | `cargo test -p ln-zlib` passes the split-boundary suite; the host inventory names `zlib`; a 10k init/push/close loop shows flat RSS |
| 7 | echo, fragmentation, ping/pong, close codes, invalid UTF-8 and the 128 MiB/131 072 limits pass against the fixture, under Node and onde |
| 8 | both deflate modes interoperate; `MessageEvent`/`CloseEvent`/`ErrorEvent` shapes match; `binaryType` cases pass |
| 9 | the surface test lists every name in §1.1; all four §10.2 build rows pass in `test/features/run.sh`; cold-start delta is recorded |
| 10 | every suite in §11.1 is green; conformance is recorded from Node and reproduces; interop passes both directions; bench numbers are in §17 |
| 11 | ADR-0013 is accepted; §17 is filled; the roadmap/compat/README/internals edits from §13.2 item 10 are in the tree |


## 14. Risks

| ID | Risk | Impact | Mitigation | Trigger to act |
|---|---|---|---|---|
| W1 | QuickJS throughput on frame parsing and stream bookkeeping | WebSocket/fetch slower than the gates | benchmark in WP1/WP7, batch reads, avoid per-byte closures; Rust unmask/scan helper behind the same JS surface | echo gate missed after WP7 |
| W2 | Polyfill drift or a bad adapter (wrong class instance, backpressure, tee, BYOB) | hangs or lost data in fetch bodies | pinned build + SHA-256 check; the 44-check probe and the §4.2 seams in the suite; a re-vendor reruns both before the version changes | any hang, or a probe delta after a re-vendor |
| W3 | Redirect/body replay edge cases | wrong method or duplicated body | the §7.2 table is the test matrix; replayable bodies are buffered, streams reject on replay | conformance redirect case fails |
| W4 | WebSocket close/abort races | flaky tests, stuck sockets | one close path in the state machine; 10 s handshake and 1 s close timeouts; fault-injection fixture modes; fd soak | any flaky close test |
| W5 | zlib streaming state leaks or unbounded output | memory growth, OOM | per-call `maxOutput`, teardown close, buffered-path caps (D91), gzip split-boundary tests, soak test | RSS growth in `test/soak` |
| W6 | Lazy globals change observable descriptors, or first-use cost surprises a caller | a consumer that reads `Object.getOwnPropertyDescriptor` sees an accessor; first use pays ≈3 ms | D93 records the descriptor shape; the accessor has a setter; WP9 records first-use cost; programs that need eager data properties can assign them | cold-start delta > 0.5 ms after lazy installation, or a corpus case that requires a data property |
| W7 | TLS/agent behaviour differs from undici (pool reuse, timeouts) | timing differences, connection leaks | dedicated agents, connection-count tests, fd soak; document timing-only differences in D87 | socket count grows in sequential fetch test |
| W8 | Compression interop with real servers | failed fetch on `br`/`zstd`-only responses | Node also advertises only gzip/deflate; if a server sends an unadvertised coding, pass the bytes through unchanged and let the caller see `content-encoding` | a real-world host returns `br` without being asked |

## 15. Planned divergences

These enter `compat.md` §3 with their tests when the code lands. IDs are reserved now so the plan
and the matrix cannot drift.

**D87 — No undici dispatcher, proxy or pool surface.** `fetch` rejects a `dispatcher` option with
`TypeError`; there is no `node:undici`, `ProxyAgent`, `setGlobalDispatcher`/`getGlobalDispatcher`,
and `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` are not read. Connections come from two internal
`http`/`https` agents. Rationale: onde's transport is ADR-0006/ADR-0007, and a second dispatcher
surface would be a second transport with its own TLS and permission questions. Test:
`test/js/lib/fetch.test.js` (dispatcher rejection; a proxy listener receives nothing while
`HTTP_PROXY` is set) and `test/perm/cases/fetch.js`.

**D88 — `permessage-deflate` is offered with no context takeover.** The offer carries
`client_no_context_takeover` and `server_no_context_takeover`; Node offers `client_max_window_bits`
and accepts context takeover. The implementation still supports takeover when the server declines
the parameters, so interoperability is not affected; only the handshake and the default memory
profile differ. Test: `test/js/lib/websocket.test.js` asserts the offer and both deflate modes
against the fixture. Rationale: a per-message DEFLATE stream bounds memory and fits the streaming
zlib state; context takeover is an optimization, not a semantic.

**D89 — fetch and WebSocket mint no async resource ids.** Callbacks inherit the dispatching async
context, as sockets do (D57); `executionAsyncId()` inside a fetch reaction or a WebSocket listener
is the dispatcher's id, `triggerAsyncId()` points at it, and no `init` is reported for
`FETCH`/`WEBSOCKET`. Rationale: per-socket ids are a D57 gap for all of net/http; adding them only
for the web layer would make async context inconsistent. Test: `test/async/web-context.js`.

**D90 — `Blob`/`File`/`FormData` are not structured-cloneable or worker-portable.** `structuredClone`
throws `DataCloneError` for all three (Node clones `Blob`/`File`), `postMessage` cannot carry them,
and `buffer.resolveObjectURL`/`fs.openAsBlob` are absent. Rationale: M11 is the fetch surface; the
clone/transfer path is the M5 serialization table's job and is tracked as a post-M11 item. Test:
`test/js/lib/blob-formdata.test.js` and `test/proc/child-process.js` cases.

**D91 — The two internal buffering paths are capped.** `integrity` verification buffers the decoded
body up to 256 MiB, and `Response.formData()` parses at most 16 MiB; exceeding either errors with
`TypeError` and an `ERR_BUFFER_TOO_LARGE` cause. Node/undici documents no such caps. Streamed bodies
and the user-requested `text()`/`arrayBuffer()`/`bytes()`/`blob()`/`json()` consumers are not
capped, because those either never accumulate or buffer only because the caller asked for the whole
body. Rationale: the caps exist so a CLI that opts into whole-body handling has a bound, without
changing the streaming contract. Test: `test/js/lib/fetch.test.js` (cap-overflow cases behind
`ONDE_SLOW_TESTS=1`); the conformance corpus covers the normal path only, because the default suite
must not allocate hundreds of megabytes.

**D92 — Web Streams validation errors use the WHATWG reference wording, not Node's.** The error
class and any `code` match Node; the message text follows the vendored polyfill's WebIDL converters.
For example `TypeError: First parameter is not an object.` where Node says `The "source" argument must
be of type object. Received null`, and `TypeError: The stream is not in a state that permits enqueue`
where Node says `Invalid state: Controller is already closed`. Rationale: the vendored build is
byte-identical upstream, and rewriting its messages would fork it and be lost on every re-vendor, for
text no program should branch on. The probe's thirteen cases are pinned by `stream-web.test.js` so a
re-vendor cannot change them silently. Test: `test/js/lib/stream-web.test.js`.

**D93 — The web-platform globals are lazy accessor properties.** `ReadableStream`, `WritableStream`,
`TransformStream`, both strategies (and, when they land, `Headers`/`Request`/`Response`/`fetch`, the
text and compression streams and `WebSocket`) are installed as `get`/`set` accessors that load their
module on first read; Node installs eager data properties. Both are non-enumerable, writable and
configurable, so only the accessor-vs-data shape differs. `Blob`/`File`/`FormData` stay data
properties. Rationale: the 71,716-byte polyfill costs ≈3.3 ms to compile and run in a release build,
which would exceed the +0.5 ms cold-start gate for every program, including ones that never touch the
web platform; the accessor is the price of keeping the M7 envelope. The setter replaces the accessor
with a data property, so assignment behaves as in Node. Test: `test/js/lib/surface.test.js` asserts
the descriptors, `delete`, and assignment.

## 16. Open questions

These are decisions the implementation may need to settle; each has a recommended answer so work
does not stop on them.

1. **Should `Request` keep the URL fragment?** The oracle shows Node keeping `#c` in `Request.url`
   while `fetch` strips it. Recommendation: match the oracle and record it; do not "fix" it.
2. **Should the streamed body be capped?** No — streaming is backpressured; only the buffered
   paths are capped (§7.4, D91).
3. **Should `Blob` be disk-backed for `fs.openAsBlob`?** Not in M11 (D90); revisit with the clone
   work.
4. **Should `permessage-deflate` context takeover be offered?** No. The no-takeover offer bounds
   memory; the decoder still supports takeover, so a server that declines interoperates (D88).
5. **Should `fetch` read proxy environment variables?** Not without a proxy-capable transport;
   D87 records it. A future `--use-env-proxy` would be its own ADR.
6. **Should `node:zlib` gain streaming in M11?** No; CompressionStream already exercises the state
   machine, so the public streaming API can land later on a tested base (D47 unchanged).

## 17. Acceptance record

Filled in when M11 closes; this is the milestone's evidence table, not a progress log.

| Field | Recorded value |
|---|---|
| Cold-start delta (release, median of 25) | |
| Binary-size delta (release, compressed) | |
| Fetch throughput, 10 MB (onde vs Node, vs raw `http.get`) | |
| WebSocket echo: 64-byte round trips/s, 1 MiB MB/s | |
| New conformance cases (fetch, websocket, events) | |
| Permission cases (grant/deny/redirect/DNS) | |
| Feature-matrix assertions (four build rows) | |
| Web Streams first-use cost (release, first global read) | |
| WP estimates that moved, and why | |
| Divergences as landed (D87–D93, any additions) | |
| Places this plan was wrong | |
