"use strict";

// `stream/web` — the WHATWG stream classes.
//
// The 13 core state machines are the vendored `web-streams-polyfill` build, adapted by
// `internal/web/streams.js`. Text streams come from `internal/web/text-streams.js`, and
// compression streams come from `internal/web/compression.js` when `node-zlib` is compiled in.
// Node's leaked `ReadableStreamTee` is deliberately absent (docs/m11-plan.md §3).

const streams = require("internal/web/streams");
const textStreams = require("internal/web/text-streams");

const exportsObj = {
    ByteLengthQueuingStrategy: streams.ByteLengthQueuingStrategy,
    CountQueuingStrategy: streams.CountQueuingStrategy,
    ReadableByteStreamController: streams.ReadableByteStreamController,
    ReadableStream: streams.ReadableStream,
    ReadableStreamBYOBReader: streams.ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest: streams.ReadableStreamBYOBRequest,
    ReadableStreamDefaultController: streams.ReadableStreamDefaultController,
    ReadableStreamDefaultReader: streams.ReadableStreamDefaultReader,
    TextDecoderStream: textStreams.TextDecoderStream,
    TextEncoderStream: textStreams.TextEncoderStream,
    TransformStream: streams.TransformStream,
    TransformStreamDefaultController: streams.TransformStreamDefaultController,
    WritableStream: streams.WritableStream,
    WritableStreamDefaultController: streams.WritableStreamDefaultController,
    WritableStreamDefaultWriter: streams.WritableStreamDefaultWriter,
};

const host = globalThis.__ln_host;
if (host === undefined || host === null || !host.features || host.features.zlib) {
    const compression = require("internal/web/compression");
    exportsObj.CompressionStream = compression.CompressionStream;
    exportsObj.DecompressionStream = compression.DecompressionStream;
}

module.exports = exportsObj;
