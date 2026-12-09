"use strict";

// Self-check for `onde:zstd`. Skips under plain node (onde extension namespace).

if (typeof globalThis.__ln_host !== "object") {
    console.log("skip: onde host unavailable");
    process.exit(0);
}

const assert = require("assert");
const zstd = require("onde:zstd");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed += 1;
    } catch (error) {
        failed += 1;
        failures.push(`${name}: ${error && error.stack ? error.stack : error}`);
    }
}

test("onde:zstd is not reachable as bare zstd or node:zstd", () => {
    assert.throws(() => require("zstd"), { code: "MODULE_NOT_FOUND" });
    assert.throws(() => require("node:zstd"), { code: "ERR_UNKNOWN_BUILTIN_MODULE" });
});

test("compress/decompress round-trips strings, Buffers, empty, TypedArrays, and large payloads", () => {
    const emptyPacked = zstd.compress("");
    assert(Buffer.isBuffer(emptyPacked));
    // Zstd frame magic: 0xFD2FB528 in little-endian (28 B5 2F FD)
    assert.strictEqual(emptyPacked.readUInt32LE(0), 0xfd2fb528);
    assert.deepStrictEqual(zstd.decompress(emptyPacked), Buffer.alloc(0));

    const text = "onde zstd plugin package compression ".repeat(1000);
    const packed = zstd.compress(text);
    assert(Buffer.isBuffer(packed));
    assert(packed.length < text.length / 20);
    const restored = zstd.decompress(packed);
    assert(Buffer.isBuffer(restored));
    assert.strictEqual(restored.toString("utf8"), text);

    const binary = Buffer.alloc(65536);
    for (let i = 0; i < binary.length; i += 1) binary[i] = (i * 17) & 0xff;
    assert.deepStrictEqual(zstd.decompress(zstd.compress(binary)), binary);

    const u16 = new Uint16Array([0x1234, 0x5678, 0x9abc]);
    assert.deepStrictEqual(
        zstd.decompress(zstd.compress(u16)),
        Buffer.from(u16.buffer, u16.byteOffset, u16.byteLength),
    );
});

test("compress honors explicit compression levels 1..=22", () => {
    const payload = Buffer.from("repeatable data ".repeat(2000));
    const fast = zstd.compress(payload, { level: 1 });
    const high = zstd.compress(payload, { level: 19 });
    assert(high.length <= fast.length);
    assert.deepStrictEqual(zstd.decompress(fast), payload);
    assert.deepStrictEqual(zstd.decompress(high), payload);
});

test("decompress enforces maxOutputLength before unbounded allocation", () => {
    const packed = zstd.compress(Buffer.alloc(32768, 0x41));
    assert.throws(() => zstd.decompress(packed, { maxOutputLength: 1024 }), {
        code: "ERR_BUFFER_TOO_LARGE",
    });
    assert.strictEqual(zstd.decompress(packed, { maxOutputLength: 32768 }).length, 32768);
    assert.strictEqual(zstd.decompress(packed, { maxOutputLength: 0 }).length, 32768);
});

test("corrupt inputs and invalid arguments throw coded errors", () => {
    assert.throws(() => zstd.decompress(Buffer.alloc(0)), { code: "Z_DATA_ERROR" });
    assert.throws(() => zstd.decompress(Buffer.from([1, 2, 3, 4, 5])), { code: "Z_DATA_ERROR" });
    assert.throws(() => zstd.compress(123), { code: "ERR_INVALID_ARG_TYPE" });
    assert.throws(() => zstd.compress("hi", { level: 0 }), { code: "ERR_OUT_OF_RANGE" });
    assert.throws(() => zstd.compress("hi", { level: 23 }), { code: "ERR_OUT_OF_RANGE" });
    assert.throws(() => zstd.compress("hi", { level: "3" }), { code: "ERR_INVALID_ARG_TYPE" });
    assert.throws(() => zstd.decompress(zstd.compress("hi"), { maxOutputLength: -1 }), {
        code: "ERR_OUT_OF_RANGE",
    });
});

console.log(`zstd: ${passed} passed, ${failed} failed`);
for (const msg of failures) console.log(`  FAIL ${msg}`);
process.exitCode = failed === 0 ? 0 : 1;
