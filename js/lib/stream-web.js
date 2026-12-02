"use strict";

// `stream/web` — the WHATWG stream classes.
//
// The state machines are the vendored `web-streams-polyfill` build, adapted by
// `internal/web/streams.js`. The text and compression streams (`TextEncoderStream`,
// `TextDecoderStream`, `CompressionStream`, `DecompressionStream`) are M11 WP2 and are not exported
// yet; Node's leaked `ReadableStreamTee` is deliberately absent (docs/m11-plan.md §3).

const streams = require("internal/web/streams");

module.exports = {
    ByteLengthQueuingStrategy: streams.ByteLengthQueuingStrategy,
    CountQueuingStrategy: streams.CountQueuingStrategy,
    ReadableByteStreamController: streams.ReadableByteStreamController,
    ReadableStream: streams.ReadableStream,
    ReadableStreamBYOBReader: streams.ReadableStreamBYOBReader,
    ReadableStreamBYOBRequest: streams.ReadableStreamBYOBRequest,
    ReadableStreamDefaultController: streams.ReadableStreamDefaultController,
    ReadableStreamDefaultReader: streams.ReadableStreamDefaultReader,
    TransformStream: streams.TransformStream,
    TransformStreamDefaultController: streams.TransformStreamDefaultController,
    WritableStream: streams.WritableStream,
    WritableStreamDefaultController: streams.WritableStreamDefaultController,
    WritableStreamDefaultWriter: streams.WritableStreamDefaultWriter,
};
