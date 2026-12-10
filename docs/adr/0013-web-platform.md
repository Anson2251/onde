# ADR-0013: The web platform is JavaScript over the existing transport

- Status: proposed (2026-11-29; the Web Streams implementation was settled on 2026-12-01). Target:
  M11 (1.1), after M9. Nothing here changes 1.0.
- Date: 2026-11-29, amended 2026-12-01
- Related: [0006 handles and events](0006-handles-and-events.md),
  [0007 HTTP codec](0007-http-codec.md), [0009 async context](0009-async-context.md),
  [0011 permissions](0011-permissions.md), [M11 plan](../plans/m11-plan.md),
  [Web Streams spike](../research/web-streams-polyfill-2026-12-01.md), [compat](../reference/compat.md),
  [roadmap](../roadmap.md)

## 1. Context

Node 18+ ships a browser-shaped web platform as globals: `fetch`, `Headers`, `Request`,
`Response`, `FormData`, `Blob`, `File`, `WebSocket`, the Web Streams classes and the text and
compression streams built on them. onde ships none of them. `compat.md` records `fetch` and
`WebStreams` as absent 1.1 candidates; `WebSocket` is not recorded at all. The 1.0 milestone (M9)
is next, so this work is scheduled as M11 on the 1.1 track.

Four questions decide almost all of the cost:

1. **Where does the code run?** Node implements `fetch` and `WebSocket` in undici, in JavaScript,
   over its own socket and TLS layer. onde already has a JavaScript `net`/`tls`/`http`/`https`
   stack with a Rust transport underneath (ADR-0006, ADR-0007). A second transport would duplicate
   DNS, TLS, pooling and the permission gate.
2. **How do bodies stream?** `Response.body` is a WHATWG `ReadableStream`, and `Content-Encoding:
   gzip`/`deflate` bodies must be decoded while they stream, not after buffering the whole body.
   onde's `node:zlib` is deliberately whole-buffer (D47), so the decoder fetch needs does not exist
   yet.
3. **Who owns WebSocket bytes?** A WebSocket connection begins with an HTTP/1.1 upgrade and then
   stops being HTTP. onde's client parser parks at a message boundary; bytes read past a `101`
   cannot be handed back (D44). Reusing `http.request` would lose frames that arrive in the same
   packet as the handshake response.
4. **Who writes the Web Streams state machines?** Reader locking, `tee`, cancel propagation, BYOB
   and backpressure are the subtle part of the surface, and they are not specific to onde. Hand-roll
   them, port Node's `internal/webstreams`, or vendor a maintained WHATWG implementation?

## 2. Options

| # | Shape | What it buys | What it costs |
|---|---|---|---|
| A | **JavaScript over the existing transport**, plus streaming gzip/deflate state in `ln-zlib` | reuses net/tls/http, the agents, DNS, and `net.connect` permission checks; one small Rust addition; full control of the WebSocket handover | streams and frame parsing execute in QuickJS (no JIT); the zlib state machine is new host surface |
| B | JavaScript, no Rust changes: buffer compressed bodies, no deflate extension | smallest diff; no new host operations | contradicts the parity bar: `Response.body` stops streaming for compressed responses, memory scales with the body, and Node's client negotiates `permessage-deflate` |
| C | A Rust WebSocket codec (`ln-ws`) plus streaming zlib | best byte-level performance and hardening | a second sans-io codec, a new handle family, its own fuzz corpus; the HTTP hardening argument (20k req/s) does not transfer to message-framed traffic; delays the milestone |

### 2.1 Web Streams implementation

| # | Shape | What it buys | What it costs |
|---|---|---|---|
| S1 | Hand-rolled WHATWG implementation in `internal/web/streams.js` | no dependency; full control of the messages | 8 engineering days in the plan, and §4.2 of the plan is exactly the list of cases a fresh implementation gets wrong; the tests would be our only conformance evidence |
| S2 | Port Node's `internal/webstreams` | exact Node semantics and message text | tied to primordials, internal validators and Node's bindings; the port is larger than writing the classes and tracks Node, not the spec |
| S3 | **Vendor `web-streams-polyfill` 4.5.1** (ponyfill build) | the WHATWG reference implementation, MIT, no dependencies, 71,716 B; the class surface M11 needs, including BYOB, tee, `pipeTo`, async iteration and `ReadableStream.from`; upstream runs WPT | a third-party source to pin and re-vendor; validation message text follows the reference wording, not Node's (D92); a ≈3 ms first-load cost (D93) |

S3 is the decision. The 44-check differential probe in the [research
note](../research/web-streams-polyfill-2026-12-01.md) produced byte-identical output on Node 26.13.1
and onde, and against Node's own `stream/web` the only differences were the export list and thirteen
validation messages; every behavioral check matched.

## 3. Decision

**A. The web platform is JavaScript in `js/lib`; Rust gains only a syscall-shaped capability.**

1. **Layering.** `fetch` is built on `http`/`https` with dedicated agents. `WebSocket` performs its
   own handshake and framing over `net.connect`/`tls.connect`, not over `http.request`, because of
   the `101`-handover problem in §1.3. The HTTP response head of the WebSocket handshake is parsed
   by a bounded scan of the first 16 KiB; frames are parsed by a JavaScript state machine.
2. **Bodies.** Every request and response body is a WHATWG `ReadableStream` from the vendored
   build. Decompression is a stream of `inflate` updates, so a 1 GB gzip download costs bounded
   memory.
3. **Streaming zlib.** `ln-zlib` gains `Inflater`/`Deflater` state over flate2's `Decompress`/
   `Compress`, exposed as synchronous host calls keyed by an id. gzip framing (header, CRC32,
   ISIZE, concatenated members) is implemented in `ln-zlib` because the workspace pins flate2's
   `rust_backend`, where the gzip constructors are compiled out. `node:zlib` keeps its whole-buffer
   API in M11 (D47 is unchanged); the streaming API is internal to `fetch`, `WebSocket` and
   `CompressionStream`/`DecompressionStream`.
4. **Extensions.** `permessage-deflate` is offered with `client_no_context_takeover` and
   `server_no_context_takeover`. The inflater still supports context takeover, because a server may
   decline those parameters; the offer only prefers the bounded-memory mode. D88 records the
   handshake difference from Node, which offers `client_max_window_bits`.
5. **Scope boundaries.** No `EventSource` (not a Node global in the reference build), no
   `WebSocketStream`, no transferable streams (Node has none), no HTTP/2 or HTTP/3, no undici
   dispatcher or proxy surface (D87), `Blob`/`File`/`FormData` are not structured-cloneable yet
   (D90), and the two internal buffering paths are bounded (D91). The WebCrypto `crypto` global is a
   separate candidate; M11 does not add it.
6. **Installation.** `bootstrap.js` installs the stream, transport and event globals as lazy
   accessor properties: the first read loads the module, the setter replaces the accessor with a data
   property. Node installs eager data properties, but the polyfill costs ≈3.3 ms to compile and run
   in a release build, which alone would exceed the +0.5 ms cold-start gate; the descriptor
   difference is D93. `Blob`/`File`/`FormData` stay eager because they are small and load the stream
   classes only when a body is constructed.
7. **Web Streams.** The WHATWG classes are the pinned `web-streams-polyfill` 4.5.1 ponyfill build
   under `js/vendor/web-streams-polyfill/`, required unchanged by
   `js/lib/internal/web/streams.js`. `TextEncoderStream`/`TextDecoderStream`,
   `CompressionStream`/`DecompressionStream` and the `toWeb`/`fromWeb` interop remain onde's: they
   are `TransformStream` users and bridges, not stream state machines. A re-vendor is a byte-for-byte
   replacement plus a probe run; local patches are not accepted, because they would fork the build
   and be lost on the next update.

## 4. Consequences

- **Reuse.** Fetch and WebSocket inherit DNS, TLS verification, connection pooling, SIGPIPE
  behaviour and the permission model without a second implementation. In particular both obey
  `net.connect` on every hop, including redirects, because they never open a socket themselves.
- **Cost.** Roughly 5–7k lines of JavaScript and 300–450 lines of Rust, plus fixtures and a
  conformance corpus. The stream state machines are the vendored build, not our lines; WP1 drops from
  eight engineering days to two. The third-party surface is one MIT file, 71,716 bytes, with no
  dependencies, pinned by version and SHA-256, and its notice stays in the file and beside it. The
  build has no new C dependency and no new Cargo feature: the modules ride on `node-net`, `node-tls`
  and `node-zlib`.
- **Performance.** Streams and frame parsing are interpreted. The plan sets measured gates (cold
  start, fetch throughput, WebSocket echo) and records the escalation path: if the frame gate
  fails, the masking/scan loop moves to a small Rust helper behind the same JavaScript surface.
- **Divergences.** D87 (no dispatcher/proxy/pool surface), D88 (`permessage-deflate` parameters),
  D89 (no async resource ids for fetch/WebSocket), D90 (no clone/transfer for Blob/File/FormData,
  no `buffer.resolveObjectURL`, no `fs.openAsBlob`), D91 (bounded internal buffering for `integrity`
  and `formData()`), D92 (Web Streams validation messages use the reference wording), D93 (the
  web-platform globals are lazy accessors). Each enters `compat.md` with a test when the code lands.
- **Tests.** The same differential harness as the rest of the stdlib: every case runs under Node
  and onde; the conformance corpus is recorded from Node; fixture servers are runtime-agnostic so
  the two clients can be tested against each other.

## 5. Alternatives rejected

- **B, buffered decompression.** The public web is compressed by default, so the common path would
  break the one property `Response.body` exists for. Buffering also defeats the memory bound a
  soak test needs.
- **C, Rust WebSocket codec.** It re-opens a decision ADR-0007 already made for HTTP under a
  different workload: HTTP has a per-request parse cost at 20k req/s; WebSocket work is per
  message, and the JavaScript path measures against the gates in the plan. The JavaScript surface
  can later move behind a Rust codec without changing a single user-visible API, which is the
  cheaper direction to defer.
- **S1, hand-rolled Web Streams.** It buys no dependency but spends eight days on the part of the
  surface where a subtle bug is indistinguishable from a hang, and it would leave the project with
  less conformance evidence than the reference implementation already has. The adapter and the
  integration tests are where onde-specific bugs can actually live.
- **S2, porting Node's `internal/webstreams`.** It buys Node's exact error text, at the cost of
  importing primordials, internal validators and a build-internal module graph that would need
  re-porting on every Node change. The message text it would preserve is recorded as D92 instead.
