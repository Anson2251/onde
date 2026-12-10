# Web Streams: vendor `web-streams-polyfill` or hand-roll the state machines? (2026-12-01)

Status: **decision input, adopted.** M11's plan said "implemented from the WHATWG Streams
Standard" (hand-rolled, 8 engineering days in WP1). This page asks the other question — can a
maintained spec implementation be the source instead — and answers it with measurements on this
machine. The outcome is recorded in [m11-plan.md](../plans/m11-plan.md) §4 and §15 (D92, D93) and
[ADR-0013](../adr/0013-web-platform.md) §2.1/§3.

Short answer: **yes.** `web-streams-polyfill` 4.5.1 is the WHATWG reference implementation,
MIT-licensed with no dependencies, 71,716 bytes minified, and a 44-check probe produced
**byte-identical output on Node 26.13.1 and onde** (release build, same engine as the vendor would
load in). Against Node's own `node:stream/web`, every behavioral check matched; the only deltas are
the export list and thirteen validation message texts, both of which are now recorded divergences.
The remaining cost is the adapter, the text/compression streams and the tests — not the stream
state machines. WP1 landed on 2026-12-01: `node:stream/web` exports the 13 core classes and the five
globals are installed lazily (`test/js/lib/stream-web.test.js`).

Machine: macOS arm64, Node v26.13.1, `target/release/onde` built 2026-11-30, polyfill downloaded
from the npm registry on 2026-12-01.

## 1. What the package is

| Field | Value |
|---|---|
| Package | [`web-streams-polyfill`](https://github.com/MattiasBuelens/web-streams-polyfill) 4.5.1, published 2026-11-06 |
| License | MIT (`Copyright (c) 2026 Mattias Buelens`, `2016 Diwank Singh Tomer`), no dependencies |
| Build used | `dist/ponyfill.js`: UMD, ES2015+, does **not** touch globals, CJS-compatible branch |
| Size | 71,716 B as shipped; 71,056 B after this repo's oxc pass; 15,784 B gzip / 14,460 B xz |
| Exports | the 13 core classes of `node:stream/web`: `ReadableStream`, `WritableStream`, `TransformStream`, the default and byte controllers, the default and BYOB readers, the BYOB request, the default writer/controller, the transform controller, and both queuing strategies |
| Spec surface | what M11 asked for: default and byte streams, BYOB, `autoAllocateChunkSize`, `tee` (default and byte), the full `pipeTo`/`pipeThrough` algorithm, `values()`/async iteration, `ReadableStream.from`, `desiredSize`/backpressure, both strategies |
| Not included | `TextEncoderStream`, `TextDecoderStream`, `CompressionStream`, `DecompressionStream` — the plan already owns those as `TransformStream` users |

The variant matters: `dist/polyfill.js` replaces the global classes when evaluated, which would
make `node:stream/web` a different set of objects from the globals. The ponyfill build is the one
that composes with onde's own installation, and it is also the one that can be required by the
embedded module loader without side effects.

## 2. Engine fit

The polyfill is plain ES2015+ and was audited for host dependencies (the whole file is one line
after its header, so this is a text scan of all 71 KB):

| It reaches for | onde has | Evidence |
|---|---|---|
| `queueMicrotask` | yes; `bootstrap.js` wraps it for async-context ids | the polyfill feature-detects it and falls back to a promise, so even a build without it works |
| `DOMException` | `js/lib/globals.js`, `name === "DOMException"`, constructible | abort of `pipeTo` produced `DOMException: This operation was aborted`, `code 20`, on both runtimes |
| `structuredClone(buffer, { transfer })` | yes, and it really detaches | `new Uint8Array(4)` became detached (`byteLength 0`, `detached true`) after a BYOB read |
| `AbortController` (for `WritableStream.abort`) | `js/lib/globals.js` | used only when a stream is aborted; feature-detected |
| `ArrayBuffer`, typed arrays, `Symbol.asyncIterator`, async generators | engine built-ins | exercised by the probe |
| Node APIs (`Buffer`, `process`, `fs`, `require`) | **none used** | no hits in the source |

`Symbol.toStringTag`, `instanceof`, and the property names on the prototypes matched Node in the
probe, so the classes can be installed as the globals and re-exported by `node:stream/web`. Two
lookups happen when the module is evaluated rather than when a stream is used — `globalThis.DOMException`
and the promise helpers — so the adapter must load after `js/lib/globals.js`; the plan's lazy
accessors and bootstrap order guarantee that, and an eager load would have to preserve it.

## 3. The probe

[`test/js/spikes/web-streams-polyfill.js`](../../test/js/spikes/web-streams-polyfill.js) runs 44
checks and prints one `name = result` line per check, so two runs can be diffed. Every check races a
250 ms timer, so a promise that never settles prints `pending` instead of hanging.

```sh
node test/js/spikes/web-streams-polyfill.js native > /tmp/native.out
node test/js/spikes/web-streams-polyfill.js js/vendor/web-streams-polyfill/ponyfill.js > /tmp/node-poly.out
target/release/onde test/js/spikes/web-streams-polyfill.js \
    js/vendor/web-streams-polyfill/ponyfill.js > /tmp/onde-poly.out

diff /tmp/node-poly.out /tmp/onde-poly.out      # empty
diff /tmp/native.out /tmp/onde-poly.out         # export list + message text only
```

Coverage: constructor validation and strategies, locking and `releaseLock`, pending read vs
`close`/`error`, `enqueue` after close, pull counts and `desiredSize` under a
`CountQueuingStrategy`, default and BYOB byte reads (including buffer detach and `min`), `tee` for
both chunked and byte streams (including the composite cancel reason), `pipeTo` with
`preventClose`/destination error/`AbortSignal`/bad signal, `pipeThrough`, `TransformStream`
transform/flush/backpressure, writer state and error, abort, `values()` with early `break` and
`preventCancel`, `ReadableStream.from` for iterables/async iterables/streams, and the tags and
prototype names.

Result:

| Comparison | Delta |
|---|---|
| Node 26.13.1 + polyfill vs onde + polyfill | **none**: 44/44 lines identical, including messages and backpressure numbers |
| Node 26.13.1 native vs onde + polyfill | 1 export line; 13 validation message lines; every behavior and error class identical |

The 13 messages are the polyfill's WHATWG-reference wording where Node uses its own WebIDL wording.
Two examples from the probe:

| Case | Node 26.13.1 | polyfill 4.5.1 |
|---|---|---|
| `new ReadableStream(null)` | `TypeError: The "source" argument must be of type object. Received null` | `TypeError: First parameter is not an object.` |
| `stream.getReader()` while locked | `TypeError: Invalid state: ReadableStream is locked` | `TypeError: This stream has already been locked for exclusive reading by another reader` |

That is the only class of difference, and it is recorded as **D92** rather than patched in the
vendored file (patching would fork the upstream build and be lost on the next update). The export
list difference is not a divergence: M11 adds `TextEncoderStream`, `TextDecoderStream`,
`CompressionStream` and `DecompressionStream` itself (Node's `node:stream/web` exports them), and
Node's leaked `ReadableStreamTee` stays unreproduced, as the plan already recorded.

## 4. Cost

Loading the build, measured five times each; `read`/`compile`/`run` split with
`fs.readFileSync` + `new Function` + call:

| Runtime | read | compile | run | end-to-end `require` (median) |
|---|---:|---:|---:|---:|
| onde release | 0.08 ms | 2.92–3.32 ms | 0.10–0.19 ms | **3.99 ms** |
| onde debug | — | — | — | 9.37 ms |
| Node 26.13.1 | 0.05 ms | 0.92–1.01 ms | 0.51–0.57 ms | 1.63–1.98 ms |

The embedded module path skips the file read but not the compile, so **~3 ms is the real first-use
cost** in a release build. The M11 cold-start gate is ≤ +0.5 ms, so eager installation of the
Web Streams globals is not viable: the plan now installs them as lazy accessors (**D93**), which
leaves a program that never touches the web platform at zero cost and charges the ~3 ms to the
first `ReadableStream` access. Node installs eager data properties; that descriptor difference is
the divergence, not a behavior difference for code that uses the classes.

This is the one place where the polyfill is more expensive than the plan assumed, and it is a
one-time first-use cost, not a per-operation cost.

## 5. What the plan gives up, and what it keeps

Gives up: the 8-day WP1 (default/byte streams, controllers, readers/writers, queue, backpressure,
pipe/tee, async iteration), and the illusion that the stream state machines are onde's own code to
fix. The polyfill tracks the WHATWG spec; onde pins a version and takes upstream fixes in a
re-vendor, not a local patch.

Keeps: everything above the state machines — the adapter, `TextEncoderStream`/`TextDecoderStream`,
`CompressionStream`/`DecompressionStream`, `toWeb`/`fromWeb`, globals and their descriptors, the
fetch/WebSocket bodies built on these classes, and the differential tests that pin the integrated
surface. §4.2 of the plan stays as the list of cases the suite must pin, because a correct class can
still be broken by a wrong adapter (for example by creating the global `ReadableStream` and the
`stream/web` export as two different classes).

## 6. After integration (2026-12-01)

WP1 landed: `node:stream/web`, the five globals and the lazy accessors. The same release build,
measured before and after, 25 runs each (`onde -e ...`, median wall time):

| Measurement | Before | After |
|---|---:|---:|
| Boot (`onde -e 0`) | 11.47 ms | 11.63 ms |
| First `typeof ReadableStream` | — | 14.91 ms (+3.18 ms over boot) |
| `require("stream/web")` | — | 14.90 ms (+3.17 ms over boot) |
| Release binary | 8,047,952 B | 8,153,552 B (+105,600 B) |

The boot delta (+0.16 ms) is the accessor plus the in-flight buffer work that also differs between
the two builds, so read it as an upper bound; the first-use delta (+3.18 ms) is the polyfill and
matches §4. The binary delta is mostly the 71 KB vendored build.

## 7. Limits of this evidence

- The package ships no tests; its repository runs WPT in browsers and Node, but that is upstream's
  evidence, not ours. The 44-check probe and the M11 differential suite are the in-tree evidence.
  Importing the WPT `streams/` subset is a possible WP10 addition, not a WP1 prerequisite.
- Thirteen validation messages differ (**D92**). A wider matrix will likely find more text-only
  differences; the rule is: match the class, the `code` if any, and the behavior; record the text.
- The probe is a one-off artifact, not a harness. `test/js/lib/stream-web.test.js` is the suite that
  stays green.
- §6 measures the cost in the shipped release binary; WP9 re-measures it with the full M11 surface.

## Appendix: the vendored build

`js/vendor/web-streams-polyfill/` holds `ponyfill.js` byte-identical to the published 4.5.1 build,
its MIT `LICENSE`, and a provenance/update note. The npm integrity and file SHA-256 are recorded
there, so a re-vendor is checkable. `cargo build -p ln-runtime` parses and re-minifies the file
(71,716 → 71,056 B); the probe run against that artifact is byte-identical to the probe run against
the upstream file.
