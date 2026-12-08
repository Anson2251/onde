"use strict";

// The build-time minifier (crates/ln-runtime/build.rs) compresses the stdlib and strips whitespace
// but does not rename bindings. The Node-facing names must survive compression, so this test pins
// the surface a user can observe. It skips under plain node (the host and the minified bundle are
// onde-only).

if (typeof globalThis.__ln_host !== "object") {
    console.log("skip: onde host unavailable");
    process.exit(0);
}

let failures = 0;
function check(label, actual, expected) {
    if (actual === expected) return;
    failures += 1;
    console.log(`not ok ${label}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
}
function checkName(value, expected) {
    check(`name ${expected}`, typeof value === "function" ? value.name : undefined, expected);
}

// Capture the stream-global descriptor before anything can read it: the classes are lazy (D93).
const lazyStreamDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");

const { EventEmitter, once } = require("events");
const { Readable, Writable } = require("stream");
const { Stats } = require("fs");
const { Socket } = require("net");
const { Worker } = require("worker_threads");
const { Buffer } = require("buffer");
const util = require("util");
const path = require("path");

checkName(EventEmitter, "EventEmitter");
checkName(once, "once");
checkName(Readable, "Readable");
checkName(Writable, "Writable");
checkName(Stats, "Stats");
checkName(Socket, "Socket");
checkName(Worker, "Worker");
checkName(Buffer, "Buffer");
checkName(util.promisify, "promisify");
checkName(util.inspect, "inspect");
checkName(path.join, "join");
check("module exports keep their keys", typeof require("fs").readFile, "function");
check("module exports keep their names", require("fs").readFile.name, "readFile");

// --- web streams: lazy, then the vendored classes (D92, D93) ------------------------------------

check("stream global starts as an accessor", typeof lazyStreamDescriptor.get, "function");
check("stream global starts unloaded", lazyStreamDescriptor.value, undefined);

// The setter replaces the accessor with a data property, like assignment to Node's writable field.
globalThis.ReadableStream = function Assigned() {};
check("assignment replaces the stream global", globalThis.ReadableStream.name, "Assigned");
Object.defineProperty(globalThis, "ReadableStream", lazyStreamDescriptor);

const ReadableStream = globalThis.ReadableStream;
const loadedStreamDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");
check("stream global becomes a data property", typeof loadedStreamDescriptor.value, "function");
check("stream global is writable", loadedStreamDescriptor.writable, true);
check("stream global is non-enumerable like Node", loadedStreamDescriptor.enumerable, false);
check("stream global is configurable", loadedStreamDescriptor.configurable, true);
checkName(ReadableStream, "ReadableStream");
checkName(globalThis.WritableStream, "WritableStream");
checkName(globalThis.TransformStream, "TransformStream");
check(
    "stream/web exports the same class as the global",
    require("stream/web").ReadableStream,
    ReadableStream,
);

// M11 WP2-4 lazy globals: start as non-enumerable accessors, become writable data properties.
for (const name of [
    "TextEncoderStream",
    "TextDecoderStream",
    "CompressionStream",
    "DecompressionStream",
    "Blob",
    "File",
    "FormData",
    "Headers",
    "Request",
    "Response",
    "fetch",
]) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    check(`${name} starts as lazy accessor`, typeof before.get, "function");
    check(`${name} starts non-enumerable`, before.enumerable, false);
    const ctor = globalThis[name];
    checkName(ctor, name);
    const after = Object.getOwnPropertyDescriptor(globalThis, name);
    check(`${name} becomes data property`, typeof after.value, "function");
    check(`${name} stays non-enumerable`, after.enumerable, false);
}
check("buffer.Blob matches global Blob", require("buffer").Blob, globalThis.Blob);
check("buffer.File matches global File", require("buffer").File, globalThis.File);
check(
    "stream/web.CompressionStream matches global",
    require("stream/web").CompressionStream,
    globalThis.CompressionStream,
);

let streamMessage;
try {
    new ReadableStream(null);
} catch (error) {
    streamMessage = `${error.constructor.name}: ${error.message}`;
}
check("D92 message text", streamMessage, "TypeError: First parameter is not an object.");

// --- diagnostics_channel: the classic surface, and the Node 26 names it does not have (D94) ----

const diagnostics = require("diagnostics_channel");
check("diagnostics_channel exports channel", typeof diagnostics.channel, "function");
check("diagnostics_channel exports tracingChannel", typeof diagnostics.tracingChannel, "function");
check("boundedChannel is absent (D94)", diagnostics.boundedChannel, undefined);
check("BoundedChannel is absent (D94)", diagnostics.BoundedChannel, undefined);
check(
    "Channel#withStoreScope is absent (D94)",
    diagnostics.Channel.prototype.withStoreScope,
    undefined,
);

delete globalThis.ReadableStream;
check("delete removes the stream global", typeof globalThis.ReadableStream, "undefined");

console.log(failures === 0 ? "surface: ok" : `surface: ${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
