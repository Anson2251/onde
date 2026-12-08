"use strict";

// Differential self-check for M11 WP3: Blob, File, FormData, and node:buffer exports.
// Runs identically under `node` and `onde`.

const assert = require("assert");
const bufferMod = require("buffer");

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, body) {
    try {
        await body();
        passed += 1;
    } catch (error) {
        failed += 1;
        failures.push(`${name}: ${error && error.stack ? error.stack : error}`);
    }
}

async function main() {
    await test("node:buffer exports Blob and File identical to globals", async () => {
        assert.strictEqual(bufferMod.Blob, globalThis.Blob);
        assert.strictEqual(bufferMod.File, globalThis.File);
    });

    await test("Blob combines strings, typed arrays, ArrayBuffers, and Blobs", async () => {
        const ab = new Uint8Array([0x2d, 0x31]).buffer;
        const inner = new Blob(["ok"]);
        const b = new Blob(["hi", new Uint8Array([0x20]), new DataView(ab), ":", inner], {
            type: "TEXT/PLAIN; charset=utf-8",
        });
        assert.strictEqual(b.size, 8);
        assert.strictEqual(b.type, "text/plain; charset=utf-8");
        assert.strictEqual(Object.prototype.toString.call(b), "[object Blob]");
        assert.strictEqual(await b.text(), "hi -1:ok");

        const invalidType = new Blob([], { type: "text/plain\r\n" });
        assert.strictEqual(invalidType.type, "");
    });

    await test("Blob.slice shares backing and bytes()/arrayBuffer() isolate mutations", async () => {
        const b = new Blob(["0123456789"]);
        assert.strictEqual(await b.slice(2, 6).text(), "2345");
        assert.strictEqual(await b.slice(-3).text(), "789");
        assert.strictEqual(await b.slice(5, 2).text(), "");
        assert.strictEqual(b.slice(0, 2, "Application/JSON").type, "application/json");

        const bytes = await b.bytes();
        bytes[0] = 0x58;
        assert.strictEqual(await b.text(), "0123456789");

        const ab = await b.arrayBuffer();
        new Uint8Array(ab)[1] = 0x59;
        assert.strictEqual(await b.text(), "0123456789");
    });

    await test("Blob.stream() streams multi-chunk data via default and BYOB readers", async () => {
        const big = new Uint8Array(150 * 1024);
        for (let i = 0; i < big.length; i += 1) big[i] = i & 0xff;
        const b = new Blob([big]);

        let total = 0;
        let chunks = 0;
        for await (const c of b.stream()) {
            total += c.byteLength;
            chunks += 1;
        }
        assert.strictEqual(total, big.byteLength);
        assert(chunks >= 1);

        const small = new Blob(["abcdef"]);
        const reader = small.stream().getReader({ mode: "byob" });
        const { value, done } = await reader.read(new Uint8Array(4));
        assert.strictEqual(done, false);
        assert.strictEqual(new TextDecoder().decode(value), "abcd");
        const second = await reader.read(new Uint8Array(4));
        assert.strictEqual(second.done, false);
        assert.strictEqual(new TextDecoder().decode(second.value), "ef");
        const third = await reader.read(new Uint8Array(4));
        assert.strictEqual(third.done, true);
    });

    await test("File extends Blob with name and lastModified", async () => {
        const f = new File(["payload"], "doc.txt", {
            type: "text/plain",
            lastModified: 1700000000,
        });
        assert(f instanceof Blob);
        assert(f instanceof File);
        assert.strictEqual(f.name, "doc.txt");
        assert.strictEqual(f.lastModified, 1700000000);
        assert.strictEqual(f.size, 7);
        assert.strictEqual(f.type, "text/plain");
        assert.strictEqual(Object.prototype.toString.call(f), "[object File]");
        assert.strictEqual(await f.text(), "payload");
        assert.throws(() => new File(["a"]), TypeError);
    });

    await test("FormData CRUD, Blob wrapping, ordering, and validation", async () => {
        const fd = new FormData();
        fd.append("a", "1");
        fd.append("b", "2");
        fd.append("a", "3");
        assert.strictEqual(fd.get("a"), "1");
        assert.deepStrictEqual(fd.getAll("a"), ["1", "3"]);
        assert.strictEqual(fd.has("b"), true);
        assert.strictEqual(fd.has("missing"), false);
        assert.strictEqual(fd.get("missing"), null);

        // `set` replaces first occurrence in place and removes later duplicates
        fd.set("a", "9");
        assert.deepStrictEqual(
            [...fd.entries()],
            [
                ["a", "9"],
                ["b", "2"],
            ],
        );

        fd.append("blob", new Blob(["xy"], { type: "text/plain" }));
        const wrapped = fd.get("blob");
        assert(wrapped instanceof File);
        assert.strictEqual(wrapped.name, "blob");
        assert.strictEqual(wrapped.type, "text/plain");

        fd.append("named", new Blob(["zz"]), "custom.bin");
        assert.strictEqual(fd.get("named").name, "custom.bin");

        assert.throws(() => fd.append("bad", "text", "fn.txt"), TypeError);

        fd.delete("b");
        assert.deepStrictEqual([...fd.keys()], ["a", "blob", "named"]);
    });

    await test("FormData multipart and urlencoded round-trip via Response.formData()", async () => {
        const fd = new FormData();
        fd.append("greeting", "hello world");
        fd.append('quoted"key', "line1\r\nline2");
        const bin = new Uint8Array([0, 1, 2, 254, 255]);
        fd.append("upload", new File([bin], "data.bin", { type: "application/octet-stream" }));

        const res = new Response(fd);
        const ct = res.headers.get("content-type");
        assert(ct.startsWith("multipart/form-data; boundary="));

        const parsed = await res.formData();
        assert.strictEqual(parsed.get("greeting"), "hello world");
        assert.strictEqual(parsed.get('quoted"key'), "line1\r\nline2");
        const file = parsed.get("upload");
        assert(file instanceof File);
        assert.strictEqual(file.name, "data.bin");
        assert.strictEqual(file.type, "application/octet-stream");
        assert.deepStrictEqual(await file.bytes(), bin);

        const urlRes = new Response(
            new URLSearchParams([
                ["x", "1"],
                ["x", "2"],
                ["y", "a b"],
            ]),
        );
        const urlFd = await urlRes.formData();
        assert.deepStrictEqual(urlFd.getAll("x"), ["1", "2"]);
        assert.strictEqual(urlFd.get("y"), "a b");
    });

    console.log(`blob-formdata: ${passed} passed, ${failed} failed`);
    for (const msg of failures) console.log(`  FAIL ${msg}`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main();
