# ADR-0013: The web platform is JavaScript over the existing transport

- Status: proposed (2026-11-29). Target: M11 (1.1), after M9. Nothing here changes 1.0.
- Date: 2026-11-29
- Related: [0006 handles and events](0006-handles-and-events.md),
  [0007 HTTP codec](0007-http-codec.md), [0009 async context](0009-async-context.md),
  [0011 permissions](0011-permissions.md), [M11 plan](../m11-plan.md),
  [compat](../compat.md), [roadmap](../roadmap.md)

## 1. Context

Node 18+ ships a browser-shaped web platform as globals: `fetch`, `Headers`, `Request`,
`Response`, `FormData`, `Blob`, `File`, `WebSocket`, the Web Streams classes and the text and
compression streams built on them. onde ships none of them. `compat.md` records `fetch` and
`WebStreams` as absent 1.1 candidates; `WebSocket` is not recorded at all. The 1.0 milestone (M9)
is next, so this work is scheduled as M11 on the 1.1 track.

Three questions decide almost all of the cost:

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

## 2. Options

| # | Shape | What it buys | What it costs |
|---|---|---|---|
| A | **JavaScript over the existing transport**, plus streaming gzip/deflate state in `ln-zlib` | reuses net/tls/http, the agents, DNS, and `net.connect` permission checks; one small Rust addition; full control of the WebSocket handover | streams and frame parsing execute in QuickJS (no JIT); the zlib state machine is new host surface |
| B | JavaScript, no Rust changes: buffer compressed bodies, no deflate extension | smallest diff; no new host operations | contradicts the parity bar: `Response.body` stops streaming for compressed responses, memory scales with the body, and Node's client negotiates `permessage-deflate` |
| C | A Rust WebSocket codec (`ln-ws`) plus streaming zlib | best byte-level performance and hardening | a second sans-io codec, a new handle family, its own fuzz corpus; the HTTP hardening argument (20k req/s) does not transfer to message-framed traffic; delays the milestone |

## 3. Decision

**A. The web platform is JavaScript in `js/lib`; Rust gains only a syscall-shaped capability.**

1. **Layering.** `fetch` is built on `http`/`https` with dedicated agents. `WebSocket` performs its
   own handshake and framing over `net.connect`/`tls.connect`, not over `http.request`, because of
   the `101`-handover problem in §1.3. The HTTP response head of the WebSocket handshake is parsed
   by a bounded scan of the first 16 KiB; frames are parsed by a JavaScript state machine.
2. **Bodies.** Every request and response body is a WHATWG `ReadableStream`. Decompression is a
   stream of `inflate` updates, so a 1 GB gzip download costs bounded memory.
3. **Streaming zlib.** `ln-zlib` gains `Inflater`/`Deflater` state over flate2's `Decompress`/
   `Compress`, exposed as synchronous host calls keyed by an id. gzip framing (header, CRC32,
   ISIZE, concatenated members) is implemented in `ln-zlib` because the workspace pins flate2's
   `rust_backend`, where the gzip constructors are compiled out. `node:zlib` keeps its whole-buffer
   API in M11 (D47 is unchanged); the streaming API is internal to `fetch`, `WebSocket` and
   `CompressionStream`/`DecompressionStream`.
4. **Extensions.** `permessage-deflate` is offered with `client_no_context_takeover` and
   `server_no_context_takeover`. The inflater still supports context takeover, because a server may
   decline those parameters; the offer only prefers the bounded-memory mode. D83 records the
   handshake difference from Node, which offers `client_max_window_bits`.
5. **Scope boundaries.** No `EventSource` (not a Node global in the reference build), no
   `WebSocketStream`, no transferable streams (Node has none), no HTTP/2 or HTTP/3, no undici
   dispatcher or proxy surface (D82), `Blob`/`File`/`FormData` are not structured-cloneable yet
   (D85), and the two internal buffering paths are bounded (D86). The WebCrypto `crypto` global is a
   separate candidate; M11 does not add it.
6. **Installation.** `bootstrap.js` installs the globals eagerly, like Node. If the cold-start gate
   in [m11-plan.md](../m11-plan.md) §10.1 fails, a lazy accessor is the fallback, and that difference
   is recorded as a divergence before it is taken.

## 4. Consequences

- **Reuse.** Fetch and WebSocket inherit DNS, TLS verification, connection pooling, SIGPIPE
  behaviour and the permission model without a second implementation. In particular both obey
  `net.connect` on every hop, including redirects, because they never open a socket themselves.
- **Cost.** Roughly 6–8k lines of JavaScript and 300–450 lines of Rust, plus fixtures and a
  conformance corpus. The build has no new C dependency and no new Cargo feature: the modules ride
  on `node-net`, `node-tls` and `node-zlib`.
- **Performance.** Streams and frame parsing are interpreted. The plan sets measured gates (cold
  start, fetch throughput, WebSocket echo) and records the escalation path: if the frame gate
  fails, the masking/scan loop moves to a small Rust helper behind the same JavaScript surface.
- **Divergences.** D82 (no dispatcher/proxy/pool surface), D83 (`permessage-deflate` parameters),
  D84 (no async resource ids for fetch/WebSocket), D85 (no clone/transfer for Blob/File/FormData,
  no `buffer.resolveObjectURL`, no `fs.openAsBlob`), D86 (bounded internal buffering for `integrity`
  and `formData()`). Each enters `compat.md` with a test when the code lands.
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
