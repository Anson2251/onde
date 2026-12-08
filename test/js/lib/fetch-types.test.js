"use strict";

// Differential self-check for M11 WP4: Headers, Body mixin, Request, and Response.
// Runs identically under `node` and `onde`.

const assert = require("assert");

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
    await test("Headers CRUD, sorting, set-cookie, and OWS trimming", async () => {
        const h = new Headers([
            ["Z-Key", "  one \t"],
            ["a-key", "first"],
        ]);
        h.append("A-Key", "second");
        h.append("Set-Cookie", "a=1; Path=/");
        h.append("set-cookie", "b=2; HttpOnly");

        assert.strictEqual(h.get("z-key"), "one");
        assert.strictEqual(h.get("a-key"), "first, second");
        assert.strictEqual(h.get("set-cookie"), "a=1; Path=/, b=2; HttpOnly");
        assert.deepStrictEqual(h.getSetCookie(), ["a=1; Path=/", "b=2; HttpOnly"]);
        assert.deepStrictEqual(
            [...h.entries()],
            [
                ["a-key", "first, second"],
                ["set-cookie", "a=1; Path=/"],
                ["set-cookie", "b=2; HttpOnly"],
                ["z-key", "one"],
            ],
        );

        h.set("set-cookie", "only=1");
        assert.deepStrictEqual(h.getSetCookie(), ["only=1"]);
        h.delete("a-key");
        assert.strictEqual(h.has("a-key"), false);
        assert.strictEqual(h.get("a-key"), null);

        const copy = new Headers(h);
        assert.deepStrictEqual([...copy.entries()], [...h.entries()]);
    });

    await test("Headers validation matches Node error shapes (TypeError, no code)", async () => {
        const h = new Headers();
        for (const [fn, expected] of [
            [
                () => h.append("bad name", "v"),
                'Headers.append: "bad name" is an invalid header name.',
            ],
            [() => h.append("x-a", "a\nb"), 'Headers.append: "a\nb" is an invalid header value.'],
            [() => h.set("bad name", "v"), 'Headers.set: "bad name" is an invalid header name.'],
            [() => h.get("bad name"), 'Headers.get: "bad name" is an invalid header name.'],
            [() => h.has("bad name"), 'Headers.has: "bad name" is an invalid header name.'],
            [() => h.delete("bad name"), 'Headers.delete: "bad name" is an invalid header name.'],
            [
                () => new Headers({ "bad name": "v" }),
                'Headers.append: "bad name" is an invalid header name.',
            ],
        ]) {
            let caught = null;
            try {
                fn();
            } catch (error) {
                caught = error;
            }
            assert(caught instanceof TypeError);
            assert.strictEqual(caught.code, undefined);
            assert.strictEqual(caught.message, expected);
        }
    });

    await test("Request defaults, URL/method normalization, and validation", async () => {
        const req = new Request("http://example.com:80/a?x=1#frag");
        assert.strictEqual(req.url, "http://example.com/a?x=1#frag");
        assert.strictEqual(req.method, "GET");
        assert.strictEqual(req.destination, "");
        assert.strictEqual(req.referrer, "about:client");
        assert.strictEqual(req.referrerPolicy, "");
        assert.strictEqual(req.mode, "cors");
        assert.strictEqual(req.credentials, "same-origin");
        assert.strictEqual(req.cache, "default");
        assert.strictEqual(req.redirect, "follow");
        assert.strictEqual(req.integrity, "");
        assert.strictEqual(req.keepalive, false);
        assert.strictEqual(req.duplex, "half");
        assert(req.signal instanceof AbortSignal);
        assert.strictEqual(req.body, null);
        assert.strictEqual(req.bodyUsed, false);

        assert.strictEqual(
            new Request("http://example.com/", { method: "post", body: "x" }).method,
            "POST",
        );
        assert.strictEqual(new Request("http://example.com/", { method: "mkcol" }).method, "mkcol");
        for (const noBodyMethod of ["GET", "HEAD"]) {
            assert.throws(
                () => new Request("http://example.com/", { method: noBodyMethod, body: "x" }),
                TypeError,
            );
        }
        assert.throws(() => new Request("http://example.com/", { method: "TRACE" }), TypeError);

        const stream = new ReadableStream({
            start(c) {
                c.enqueue(new Uint8Array([65]));
                c.close();
            },
        });
        assert.throws(
            () => new Request("http://example.com/", { method: "POST", body: stream }),
            TypeError,
        );
        const withDuplex = new Request("http://example.com/", {
            method: "POST",
            body: stream,
            duplex: "half",
        });
        assert.strictEqual(await withDuplex.text(), "A");
    });

    await test("Request clone() tees body and bodyUsed blocks reuse", async () => {
        const req = new Request("http://example.com/submit", {
            method: "POST",
            body: "payload-123",
        });
        assert.strictEqual(req.headers.get("content-type"), "text/plain;charset=UTF-8");
        const cloned = req.clone();
        assert.strictEqual(await req.text(), "payload-123");
        assert.strictEqual(req.bodyUsed, true);
        assert.strictEqual(await cloned.text(), "payload-123");
        assert.throws(() => req.clone(), TypeError);
        await assert.rejects(() => req.text(), TypeError);
    });

    await test("Response defaults, status checks, null-body rules, and statics", async () => {
        const empty = new Response();
        assert.strictEqual(empty.type, "default");
        assert.strictEqual(empty.url, "");
        assert.strictEqual(empty.redirected, false);
        assert.strictEqual(empty.status, 200);
        assert.strictEqual(empty.statusText, "");
        assert.strictEqual(empty.ok, true);
        assert.strictEqual(empty.body, null);

        assert.strictEqual(new Response(null, { status: 404 }).ok, false);
        assert.throws(() => new Response(null, { status: 199 }), RangeError);
        assert.throws(() => new Response(null, { status: 600 }), RangeError);
        for (const s of [204, 205, 304]) {
            assert.throws(() => new Response("body", { status: s }), TypeError);
            assert.strictEqual(new Response(null, { status: s }).status, s);
        }

        const errRes = Response.error();
        assert.strictEqual(errRes.type, "error");
        assert.strictEqual(errRes.status, 0);
        assert.throws(() => errRes.headers.set("x-a", "1"), TypeError);

        const redir = Response.redirect("http://example.com/new", 301);
        assert.strictEqual(redir.status, 301);
        assert.strictEqual(redir.headers.get("location"), "http://example.com/new");
        assert.throws(() => redir.headers.set("x-a", "1"), TypeError);
        assert.throws(() => Response.redirect("http://example.com/", 200), RangeError);

        const jsonRes = Response.json({ hello: "world" }, { status: 201 });
        assert.strictEqual(jsonRes.status, 201);
        assert.strictEqual(jsonRes.headers.get("content-type"), "application/json");
        assert.deepStrictEqual(await jsonRes.json(), { hello: "world" });
    });

    await test("Response body mixin, BOM stripping, Buffer isolation, and clone()", async () => {
        const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x6f, 0x6b]);
        assert.strictEqual(await new Response(bomBytes).text(), "ok");

        const buf = Buffer.from("immutable");
        const bufRes = new Response(buf);
        buf[0] = 0x58;
        assert.strictEqual(await bufRes.text(), "immutable");

        const rs = new ReadableStream({
            start(c) {
                c.enqueue(new Uint8Array([104, 105]));
                c.close();
            },
        });
        const r1 = new Response(rs, { headers: { "content-type": "text/plain" } });
        const r2 = r1.clone();
        assert.strictEqual(await r1.text(), "hi");
        const blob = await r2.blob();
        assert.strictEqual(blob.type, "text/plain");
        assert.strictEqual(await blob.text(), "hi");
    });

    console.log(`fetch-types: ${passed} passed, ${failed} failed`);
    for (const msg of failures) console.log(`  FAIL ${msg}`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main();
