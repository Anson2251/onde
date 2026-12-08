"use strict";

// Differential self-check for M11 WP2: TextEncoderStream, TextDecoderStream, CompressionStream,
// DecompressionStream, and Readable/Writable/Duplex toWeb/fromWeb interop.
// Runs identically under `node` and `onde`.

const assert = require("assert");
const { Readable, Writable, Duplex, PassThrough } = require("stream");
const streamWeb = require("stream/web");

let passed = 0;
let failed = 0;
const failures = [];

function within(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
        Promise.resolve(promise).then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

async function test(name, body) {
    try {
        await within(body(), 3000);
        passed += 1;
    } catch (error) {
        failed += 1;
        failures.push(`${name}: ${error && error.stack ? error.stack : error}`);
    }
}

async function collectBytes(readable) {
    const chunks = [];
    let total = 0;
    for await (const chunk of readable) {
        const bytes =
            chunk instanceof Uint8Array
                ? chunk
                : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        chunks.push(bytes);
        total += bytes.byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
    }
    return out;
}

async function collectStrings(readable) {
    let out = "";
    for await (const chunk of readable) out += chunk;
    return out;
}

async function main() {
    await test("stream/web exports text and compression streams matching globals", async () => {
        for (const name of [
            "TextEncoderStream",
            "TextDecoderStream",
            "CompressionStream",
            "DecompressionStream",
        ]) {
            assert.strictEqual(typeof streamWeb[name], "function");
            assert.strictEqual(streamWeb[name], globalThis[name]);
        }
    });

    await test("TextEncoderStream encodes ASCII, UTF-8, and split surrogate pairs", async () => {
        const enc = new TextEncoderStream();
        assert.strictEqual(enc.encoding, "utf-8");
        const w = enc.writable.getWriter();
        const readP = collectBytes(enc.readable);
        await w.write("hi ");
        await w.write("\uD83D"); // high surrogate of 😀 (U+1F600)
        await w.write("\uDE00"); // low surrogate of 😀
        await w.write("!");
        await w.close();
        const bytes = await readP;
        assert.strictEqual(new TextDecoder().decode(bytes), "hi \uD83D\uDE00!");
    });

    await test("TextEncoderStream replaces lone high surrogates with U+FFFD", async () => {
        const enc = new TextEncoderStream();
        const w = enc.writable.getWriter();
        const readP = collectBytes(enc.readable);
        await w.write("a\uD800");
        await w.write("b\uD801");
        await w.close();
        const bytes = await readP;
        assert.strictEqual(new TextDecoder().decode(bytes), "a\uFFFDb\uFFFD");
    });

    await test("TextDecoderStream decodes split UTF-8 sequences and strips BOM", async () => {
        const dec = new TextDecoderStream("utf-8");
        assert.strictEqual(dec.encoding, "utf-8");
        assert.strictEqual(dec.fatal, false);
        assert.strictEqual(dec.ignoreBOM, false);
        const w = dec.writable.getWriter();
        const readP = collectStrings(dec.readable);
        // UTF-8 BOM + € (E2 82 AC) split across chunks
        await w.write(new Uint8Array([0xef, 0xbb]));
        await w.write(new Uint8Array([0xbf, 0xe2]));
        await w.write(new Uint8Array([0x82, 0xac]));
        await w.close();
        assert.strictEqual(await readP, "\u20AC");
    });

    await test("TextDecoderStream fatal mode rejects invalid UTF-8", async () => {
        const dec = new TextDecoderStream("utf-8", { fatal: true });
        assert.strictEqual(dec.fatal, true);
        const w = dec.writable.getWriter();
        const r = dec.readable.getReader();
        const readP = r.read().catch((e) => e);
        const writeP = w.write(new Uint8Array([0xff, 0xfe])).catch((e) => e);
        const err = await writeP;
        assert(err instanceof TypeError);
        await readP;
    });

    await test("CompressionStream and DecompressionStream round-trip all 3 formats", async () => {
        const payload = new Uint8Array(40 * 1024);
        for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;

        for (const fmt of ["gzip", "deflate", "deflate-raw"]) {
            const comp = new CompressionStream(fmt);
            const decomp = new DecompressionStream(fmt);
            const w = comp.writable.getWriter();
            const piped = comp.readable.pipeThrough(decomp);
            const readP = collectBytes(piped);
            for (let off = 0; off < payload.length; off += 4096) {
                await w.write(payload.subarray(off, off + 4096));
            }
            await w.close();
            const out = await readP;
            assert.strictEqual(out.byteLength, payload.byteLength);
            assert.deepStrictEqual(out, payload);
        }
    });

    await test("DecompressionStream handles byte-by-byte split gzip header and trailer", async () => {
        const cs = new CompressionStream("gzip");
        const cw = cs.writable.getWriter();
        const compP = collectBytes(cs.readable);
        await cw.write(new TextEncoder().encode("split across every byte boundary"));
        await cw.close();
        const packed = await compP;

        const ds = new DecompressionStream("gzip");
        const dw = ds.writable.getWriter();
        const outP = collectBytes(ds.readable);
        for (let i = 0; i < packed.byteLength; i += 1) {
            await dw.write(packed.subarray(i, i + 1));
        }
        await dw.close();
        assert.strictEqual(
            new TextDecoder().decode(await outP),
            "split across every byte boundary",
        );
    });

    await test("CompressionStream rejects invalid format and DecompressionStream rejects corrupt/empty", async () => {
        assert.throws(() => new CompressionStream("invalid-fmt"), TypeError);
        assert.throws(() => new DecompressionStream("invalid-fmt"), TypeError);

        const ds = new DecompressionStream("gzip");
        const w = ds.writable.getWriter();
        const r = ds.readable.getReader();
        const corruptOutcomes = await Promise.allSettled([
            r.read(),
            w.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).then(() => w.close()),
        ]);
        const corruptErr = corruptOutcomes.find((o) => o.status === "rejected");
        assert(corruptErr && corruptErr.reason instanceof TypeError);

        const dsEmpty = new DecompressionStream("gzip");
        const we = dsEmpty.writable.getWriter();
        const re = dsEmpty.readable.getReader();
        const emptyOutcomes = await Promise.allSettled([re.read(), we.close()]);
        const emptyErr = emptyOutcomes.find((o) => o.status === "rejected");
        assert(emptyErr && emptyErr.reason instanceof TypeError);
    });

    await test("Readable.toWeb and Readable.fromWeb round-trip", async () => {
        const src = Readable.from([Buffer.from("one-"), Buffer.from("two")]);
        const web = Readable.toWeb(src);
        assert(web instanceof streamWeb.ReadableStream);
        const back = Readable.fromWeb(web);
        let text = "";
        for await (const chunk of back) text += chunk.toString("utf8");
        assert.strictEqual(text, "one-two");
    });

    await test("Writable.toWeb and Writable.fromWeb round-trip", async () => {
        const seen = [];
        const nodeW = new Writable({
            write(chunk, _enc, cb) {
                seen.push(Buffer.from(chunk).toString("utf8"));
                cb();
            },
        });
        const webW = Writable.toWeb(nodeW);
        const backW = Writable.fromWeb(webW);
        await new Promise((resolve, reject) => {
            backW.on("error", reject);
            backW.on("finish", resolve);
            backW.write("alpha");
            backW.end("-beta");
        });
        assert.strictEqual(seen.join(""), "alpha-beta");
    });

    await test("Duplex.toWeb and Duplex.fromWeb round-trip", async () => {
        const pt = new PassThrough();
        const pair = Duplex.toWeb(pt);
        assert(pair.readable instanceof streamWeb.ReadableStream);
        assert(pair.writable instanceof streamWeb.WritableStream);

        const wrapped = Duplex.fromWeb(pair);
        const outP = (async () => {
            let text = "";
            for await (const c of wrapped) text += Buffer.from(c).toString("utf8");
            return text;
        })();
        wrapped.write("hello ");
        wrapped.end("duplex");
        assert.strictEqual(await outP, "hello duplex");
    });

    console.log(`stream-web-extras: ${passed} passed, ${failed} failed`);
    for (const msg of failures) console.log(`  FAIL ${msg}`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main();
