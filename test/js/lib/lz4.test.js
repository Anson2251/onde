"use strict";

// Self-check for `onde:lz4`. Skips under plain node (onde extension namespace).

if (typeof globalThis.__ln_host !== "object") {
    console.log("skip: onde host unavailable");
    process.exit(0);
}

const assert = require("assert");
const lz4 = require("onde:lz4");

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

test("onde:lz4 is not reachable as bare lz4 or node:lz4", () => {
    assert.throws(() => require("lz4"), { code: "MODULE_NOT_FOUND" });
    assert.throws(() => require("node:lz4"), { code: "ERR_UNKNOWN_BUILTIN_MODULE" });
});

test("compress/decompress round-trips strings, Buffers, empty, and large payloads", () => {
    assert.deepStrictEqual(lz4.decompress(lz4.compress("")), Buffer.alloc(0));
    const text = "onde lz4 bytecode compression ".repeat(1000);
    const packed = lz4.compress(text);
    assert(Buffer.isBuffer(packed));
    assert(packed.length < text.length / 10);
    const restored = lz4.decompress(packed);
    assert(Buffer.isBuffer(restored));
    assert.strictEqual(restored.toString("utf8"), text);

    const binary = Buffer.alloc(65536);
    for (let i = 0; i < binary.length; i += 1) binary[i] = (i * 13) & 0xff;
    assert.deepStrictEqual(lz4.decompress(lz4.compress(binary)), binary);
});

test("compressBlock/decompressBlock round-trips raw LZ4 blocks", () => {
    const src = Buffer.from("raw block interop payload ".repeat(200));
    const block = lz4.compressBlock(src);
    assert(block.length < src.length);
    assert.deepStrictEqual(lz4.decompressBlock(block, src.length), src);
});

test("decompress enforces maxOutputLength before allocating", () => {
    const packed = lz4.compress(Buffer.alloc(16384, 0x41));
    assert.throws(() => lz4.decompress(packed, { maxOutputLength: 1024 }), {
        code: "ERR_BUFFER_TOO_LARGE",
    });
    assert.strictEqual(lz4.decompress(packed, { maxOutputLength: 16384 }).length, 16384);
});

test("corrupt inputs and invalid arguments throw coded errors", () => {
    assert.throws(() => lz4.decompress(Buffer.from([1, 2])), { code: "Z_DATA_ERROR" });
    assert.throws(() => lz4.decompress(Buffer.from([100, 0, 0, 0, 0xff, 0xff, 0xff])), {
        code: "Z_DATA_ERROR",
    });
    assert.throws(() => lz4.compress(123), { code: "ERR_INVALID_ARG_TYPE" });
    assert.throws(() => lz4.decompressBlock(Buffer.alloc(4), -1), { code: "ERR_OUT_OF_RANGE" });
});

console.log(`lz4: ${passed} passed, ${failed} failed`);
for (const msg of failures) console.log(`  FAIL ${msg}`);
process.exitCode = failed === 0 ? 0 : 1;
