"use strict";

// Differential self-check for M11 WP5: global `fetch()` over HTTP.
// Runs identically under `node` and `onde`.

const assert = require("assert");
const crypto = require("crypto");
const http = require("http");
const zlib = require("zlib");
const { AsyncLocalStorage } = require("async_hooks");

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
        await within(body(), 5000);
        passed += 1;
    } catch (error) {
        failed += 1;
        failures.push(`${name}: ${error && error.stack ? error.stack : error}`);
    }
}

function readReqBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

async function main() {
    let connections = 0;
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const pathname = url.pathname;

        if (pathname === "/hello") {
            res.setHeader("X-Custom", "onde");
            res.setHeader("Set-Cookie", ["a=1", "b=2"]);
            res.writeHead(200, "OK", { "Content-Type": "text/plain" });
            res.end("hello fetch");
            return;
        }
        if (pathname === "/json") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({ ok: true, method: req.method, ua: req.headers["user-agent"] }),
            );
            return;
        }
        if (pathname === "/status/404") {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("not found");
            return;
        }
        if (pathname === "/status/204") {
            res.writeHead(204);
            res.end();
            return;
        }
        if (pathname === "/echo") {
            const body = await readReqBody(req);
            res.writeHead(200, {
                "Content-Type": req.headers["content-type"] || "application/octet-stream",
                "X-Method": req.method,
            });
            res.end(body);
            return;
        }
        if (pathname === "/redirect-302") {
            await readReqBody(req);
            res.writeHead(302, { Location: "/echo" });
            res.end("moved");
            return;
        }
        if (pathname === "/redirect-303") {
            await readReqBody(req);
            res.writeHead(303, { Location: "/echo" });
            res.end("see other");
            return;
        }
        if (pathname === "/redirect-307") {
            await readReqBody(req);
            res.writeHead(307, { Location: "/echo" });
            res.end("temp redirect");
            return;
        }
        if (pathname === "/redirect-loop") {
            const n = Number(url.searchParams.get("n") || "0");
            res.writeHead(302, { Location: `/redirect-loop?n=${n + 1}` });
            res.end();
            return;
        }
        if (pathname === "/gzip") {
            const payload = zlib.gzipSync(Buffer.from("compressed-payload-".repeat(500)));
            res.writeHead(200, {
                "Content-Type": "text/plain",
                "Content-Encoding": "gzip",
            });
            // Send in two chunks to exercise streaming decompression.
            const mid = Math.floor(payload.length / 2);
            res.write(payload.subarray(0, mid));
            setTimeout(() => res.end(payload.subarray(mid)), 5);
            return;
        }
        if (pathname === "/deflate") {
            const payload = zlib.deflateSync(Buffer.from("deflated-body-ok"));
            res.writeHead(200, {
                "Content-Type": "text/plain",
                "Content-Encoding": "deflate",
            });
            res.end(payload);
            return;
        }
        if (pathname === "/gzip-corrupt") {
            res.writeHead(200, { "Content-Encoding": "gzip" });
            res.end(
                Buffer.from([
                    0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff,
                    0xff,
                ]),
            );
            return;
        }
        if (pathname === "/close-conn") {
            res.writeHead(200, { Connection: "close" });
            res.end("closed");
            return;
        }
        if (pathname === "/slow-head") {
            setTimeout(() => {
                if (!res.destroyed) {
                    res.writeHead(200);
                    res.end("late");
                }
            }, 300);
            return;
        }
        if (pathname === "/slow-body") {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.write("chunk1-");
            setTimeout(() => {
                if (!res.destroyed) res.end("chunk2");
            }, 300);
            return;
        }
        res.writeHead(404);
        res.end();
    });

    server.on("connection", () => {
        connections += 1;
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
        await test("basic GET, headers, cookies, status, 404, 204, HEAD", async () => {
            const r = await fetch(`${base}/hello`);
            assert.strictEqual(r.status, 200);
            assert.strictEqual(r.ok, true);
            assert.strictEqual(r.type, "basic");
            assert.strictEqual(r.redirected, false);
            assert.strictEqual(r.url, `${base}/hello`);
            assert.strictEqual(r.headers.get("x-custom"), "onde");
            assert.deepStrictEqual(r.headers.getSetCookie(), ["a=1", "b=2"]);
            assert.strictEqual(await r.text(), "hello fetch");

            const j = await fetch(`${base}/json`);
            const data = await j.json();
            assert.strictEqual(data.ok, true);
            assert.strictEqual(data.method, "GET");

            const notFound = await fetch(`${base}/status/404`);
            assert.strictEqual(notFound.status, 404);
            assert.strictEqual(notFound.ok, false);
            assert.strictEqual(await notFound.text(), "not found");

            const noContent = await fetch(`${base}/status/204`);
            assert.strictEqual(noContent.status, 204);
            assert.strictEqual(noContent.body, null);

            const headRes = await fetch(`${base}/hello`, { method: "HEAD" });
            assert.strictEqual(headRes.status, 200);
            assert.strictEqual(await headRes.text(), "");
        });

        await test("POST with string, Buffer, FormData, and streaming ReadableStream", async () => {
            const r1 = await fetch(`${base}/echo`, { method: "POST", body: "hello-post" });
            assert.strictEqual(r1.headers.get("x-method"), "POST");
            assert.strictEqual(await r1.text(), "hello-post");

            const bin = Buffer.from([1, 2, 3, 250, 255]);
            const r2 = await fetch(`${base}/echo`, { method: "POST", body: bin });
            assert.deepStrictEqual(await r2.bytes(), new Uint8Array([1, 2, 3, 250, 255]));

            const fd = new FormData();
            fd.append("field", "val");
            fd.append("file", new File(["abc"], "a.txt", { type: "text/plain" }));
            const r3 = await fetch(`${base}/echo`, { method: "POST", body: fd });
            const echoedFd = await r3.formData();
            assert.strictEqual(echoedFd.get("field"), "val");
            assert.strictEqual(await echoedFd.get("file").text(), "abc");

            const rs = new ReadableStream({
                start(c) {
                    c.enqueue(new TextEncoder().encode("part1-"));
                    c.enqueue(new TextEncoder().encode("part2"));
                    c.close();
                },
            });
            const r4 = await fetch(`${base}/echo`, {
                method: "POST",
                body: rs,
                duplex: "half",
            });
            assert.strictEqual(await r4.text(), "part1-part2");
        });

        await test("redirect matrix: 302, 303, 307, manual, error, and loop limit", async () => {
            // 302 POST -> GET (body dropped), response.url excludes fragment per Fetch spec
            const r302 = await fetch(`${base}/redirect-302#sec`, {
                method: "POST",
                body: "dropped",
            });
            assert.strictEqual(r302.redirected, true);
            assert.strictEqual(r302.url, `${base}/echo`);
            assert.strictEqual(r302.headers.get("x-method"), "GET");
            assert.strictEqual(await r302.text(), "");

            // 303 PUT -> GET
            const r303 = await fetch(`${base}/redirect-303`, {
                method: "PUT",
                body: "dropped",
            });
            assert.strictEqual(r303.redirected, true);
            assert.strictEqual(r303.headers.get("x-method"), "GET");
            assert.strictEqual(await r303.text(), "");

            // 307 POST preserves method and body
            const r307 = await fetch(`${base}/redirect-307`, {
                method: "POST",
                body: "kept-body",
            });
            assert.strictEqual(r307.redirected, true);
            assert.strictEqual(r307.headers.get("x-method"), "POST");
            assert.strictEqual(await r307.text(), "kept-body");

            // manual returns 302 untouched
            const rManual = await fetch(`${base}/redirect-302`, { redirect: "manual" });
            assert.strictEqual(rManual.status, 302);
            assert.strictEqual(rManual.redirected, false);
            assert.strictEqual(rManual.headers.get("location"), "/echo");
            assert.strictEqual(await rManual.text(), "moved");

            // error rejects with TypeError("fetch failed")
            await assert.rejects(
                () => fetch(`${base}/redirect-302`, { redirect: "error" }),
                (err) => err instanceof TypeError && err.message === "fetch failed",
            );

            // >20 redirects rejects
            await assert.rejects(
                () => fetch(`${base}/redirect-loop`),
                (err) => err instanceof TypeError && err.message === "fetch failed",
            );
        });

        await test("gzip and deflate streaming decompression plus corrupt stream rejection", async () => {
            const gz = await fetch(`${base}/gzip`);
            assert.strictEqual(gz.headers.get("content-encoding"), "gzip");
            assert.strictEqual(await gz.text(), "compressed-payload-".repeat(500));

            const df = await fetch(`${base}/deflate`);
            assert.strictEqual(df.headers.get("content-encoding"), "deflate");
            assert.strictEqual(await df.text(), "deflated-body-ok");

            const bad = await fetch(`${base}/gzip-corrupt`);
            await assert.rejects(() => bad.text(), TypeError);
        });

        await test("AbortSignal pre-aborted, mid-head abort, and mid-body abort", async () => {
            const pre = new AbortController();
            pre.abort("stop-now");
            await assert.rejects(
                () => fetch(`${base}/hello`, { signal: pre.signal }),
                (err) => err === "stop-now",
            );

            const headAc = new AbortController();
            setTimeout(() => headAc.abort(), 30);
            await assert.rejects(
                () => fetch(`${base}/slow-head`, { signal: headAc.signal }),
                (err) => err && err.name === "AbortError",
            );

            const bodyAc = new AbortController();
            const res = await fetch(`${base}/slow-body`, { signal: bodyAc.signal });
            setTimeout(() => bodyAc.abort(), 30);
            await assert.rejects(
                () => res.text(),
                (err) => err && err.name === "AbortError",
            );
        });

        await test("connection reuse across sequential fetches and reconnect after Connection: close", async () => {
            await (await fetch(`${base}/hello`)).text();
            const before = connections;
            for (let i = 0; i < 4; i += 1) {
                const r = await fetch(`${base}/hello`);
                assert.strictEqual(await r.text(), "hello fetch");
            }
            assert(
                connections - before <= 1,
                `expected <= 1 new connection across 4 sequential fetches, saw ${connections - before}`,
            );

            const rc = await fetch(`${base}/close-conn`);
            assert.strictEqual(await rc.text(), "closed");
            const rAfter = await fetch(`${base}/hello`);
            assert.strictEqual(await rAfter.text(), "hello fetch");
        });

        await test("subresource integrity verifies sha256 match and rejects mismatch", async () => {
            const hash = crypto.createHash("sha256").update("hello fetch").digest("base64");
            const ok = await fetch(`${base}/hello`, { integrity: `sha256-${hash}` });
            assert.strictEqual(await ok.text(), "hello fetch");

            await assert.rejects(
                () =>
                    fetch(`${base}/hello`, {
                        integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
                    }),
                (err) => err instanceof TypeError && err.message === "fetch failed",
            );
        });

        await test("bad scheme and connection refused reject with TypeError('fetch failed')", async () => {
            await assert.rejects(
                () => fetch("ftp://example.com/file"),
                (err) => err instanceof TypeError && err.message === "fetch failed",
            );
            await assert.rejects(
                () => fetch("http://127.0.0.1:1/"),
                (err) =>
                    err instanceof TypeError &&
                    err.message === "fetch failed" &&
                    err.cause !== undefined,
            );
        });

        await test("AsyncLocalStorage store survives await fetch()", async () => {
            const als = new AsyncLocalStorage();
            const observed = await als.run({ traceId: "req-42" }, async () => {
                const res = await fetch(`${base}/hello`);
                const body = await res.text();
                return { store: als.getStore(), body };
            });
            assert.deepStrictEqual(observed, { store: { traceId: "req-42" }, body: "hello fetch" });
        });
    } finally {
        server.close();
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    }

    console.log(`fetch: ${passed} passed, ${failed} failed`);
    for (const msg of failures) console.log(`  FAIL ${msg}`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main();
