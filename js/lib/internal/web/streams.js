"use strict";

// The WHATWG stream classes, from the vendored `web-streams-polyfill` build.
//
// The file under `js/vendor/web-streams-polyfill/` is byte-identical to the published build; do not
// patch it here or there. A re-vendor is a byte-for-byte replacement (see the README beside it),
// and a behavior difference from Node is recorded in `docs/compat.md` (D92), not papered over.
//
// The check below is the re-vendor tripwire: a build that lost or renamed an export fails at load,
// not on the first `getReader()` call. The list is the 13 core classes `node:stream/web` exposes;
// the text and compression streams are separate modules (M11 WP2).

const polyfill = require("vendor/web-streams-polyfill/ponyfill");

const EXPORTS = [
    "ByteLengthQueuingStrategy",
    "CountQueuingStrategy",
    "ReadableByteStreamController",
    "ReadableStream",
    "ReadableStreamBYOBReader",
    "ReadableStreamBYOBRequest",
    "ReadableStreamDefaultController",
    "ReadableStreamDefaultReader",
    "TransformStream",
    "TransformStreamDefaultController",
    "WritableStream",
    "WritableStreamDefaultController",
    "WritableStreamDefaultWriter",
];

for (const name of EXPORTS) {
    if (typeof polyfill[name] !== "function") {
        throw new Error(
            `web-streams-polyfill: export "${name}" is missing; re-vendor a complete build`,
        );
    }
}

module.exports = polyfill;
