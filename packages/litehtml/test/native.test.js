"use strict";

const assert = require("assert");
const path = require("path");
const zlib = require("node:zlib");
const litehtml = require(path.resolve(__dirname, ".."));

function pixelsNonTransparent(frame) {
    let count = 0;
    for (let i = 3; i < frame.pixels.length; i += 4) {
        if (frame.pixels[i] !== 0) count += 1;
    }
    return count;
}

function pixelsDiffer(a, b) {
    const length = Math.min(a.length, b.length);
    let changed = 0;
    for (let i = 0; i < length; i += 1) {
        if (a[i] !== b[i]) changed += 1;
    }
    return changed;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function decodePng(input) {
    const png = Buffer.from(input);
    assert.deepStrictEqual(Array.from(png.subarray(0, 8)), PNG_SIGNATURE, "PNG signature");
    let offset = 8;
    let width = 0;
    let height = 0;
    let colorType = 0;
    let bitDepth = 0;
    const idat = [];
    let sawEnd = false;
    while (offset < png.length) {
        const length = png.readUInt32BE(offset);
        const type = png.toString("ascii", offset + 4, offset + 8);
        const dataStart = offset + 8;
        const data = png.subarray(dataStart, dataStart + length);
        const expectedCrc = png.readUInt32BE(dataStart + length);
        const actualCrc = zlib.crc32(png.subarray(offset + 4, dataStart + length)) >>> 0;
        assert.strictEqual(actualCrc, expectedCrc, `CRC for ${type}`);
        if (type === "IHDR") {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
            assert.strictEqual(data[10], 0);
            assert.strictEqual(data[11], 0);
            assert.strictEqual(data[12], 0);
        } else if (type === "IDAT") {
            idat.push(data);
        } else if (type === "IEND") {
            sawEnd = true;
        }
        offset = dataStart + length + 4;
    }
    assert.strictEqual(sawEnd, true, "PNG IEND chunk");
    assert.strictEqual(offset, png.length);
    return {
        width,
        height,
        bitDepth,
        colorType,
        raw: zlib.inflateSync(Buffer.concat(idat)),
    };
}

function assertPngPixelsMatch(png, expectedPixels, width, height) {
    const decoded = decodePng(png);
    assert.strictEqual(decoded.width, width);
    assert.strictEqual(decoded.height, height);
    assert.strictEqual(decoded.bitDepth, 8);
    assert.strictEqual(decoded.colorType, 6, "PNG must be 8-bit RGBA");
    const stride = width * 4;
    assert.strictEqual(decoded.raw.length, (stride + 1) * height);
    let previous = Buffer.alloc(stride);
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y += 1) {
        const row = y * (stride + 1);
        const filter = decoded.raw[row];
        assert.ok(filter >= 0 && filter <= 4, "valid PNG filter type");
        const current = Buffer.alloc(stride);
        for (let x = 0; x < stride; x += 1) {
            const left = x >= 4 ? current[x - 4] : 0;
            const up = previous[x];
            const upperLeft = x >= 4 ? previous[x - 4] : 0;
            let predictor = 0;
            if (filter === 1) predictor = left;
            else if (filter === 2) predictor = up;
            else if (filter === 3) predictor = (left + up) >> 1;
            else if (filter === 4) {
                const p = left + up - upperLeft;
                const pa = Math.abs(p - left);
                const pb = Math.abs(p - up);
                const pc = Math.abs(p - upperLeft);
                predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft;
            }
            current[x] = (decoded.raw[row + 1 + x] + predictor) & 0xff;
        }
        current.copy(pixels, y * stride);
        previous = current;
    }
    assert.strictEqual(
        Buffer.compare(pixels, Buffer.from(expectedPixels)),
        0,
        "PNG pixels after filtering must match the rendered frame",
    );
}

function testBasicFrame() {
    const html =
        "<style>html,body{margin:0;padding:0}body{background:#fefefe;padding:16px}" +
        "h1{color:#1d4ed8;font-size:28px;margin:0 0 10px}p{margin:0;color:#18202c}</style>" +
        "<h1>Hello HTML</h1><p>Some <strong>bold</strong> and <em>italic</em> text.</p>";
    const doc = litehtml.createDocument(html);
    const frame = doc.render({ width: 420, height: 180 });

    assert.strictEqual(frame.width, 420);
    assert.strictEqual(frame.height, 180);
    assert.strictEqual(frame.pixelWidth, 420);
    assert.strictEqual(frame.pixelHeight, 180);
    assert.strictEqual(frame.pixels.length, 420 * 180 * 4);
    assert.ok(frame.contentWidth > 0, "expected positive content width");
    assert.ok(frame.contentHeight > 0, "expected positive content height");
    assert.strictEqual(frame.scrollTop, 0);
    assert.ok(pixelsNonTransparent(frame) > 0, "expected painted pixels");

    // The body background is explicitly #fefefe with opaque alpha.
    assert.deepStrictEqual(Array.from(frame.pixels.slice(0, 4)), [254, 254, 254, 255]);

    // The heading and text must leave non-background pixels too.
    let nonBackground = 0;
    for (let i = 0; i < frame.pixels.length; i += 4) {
        if (frame.pixels[i] !== 254 || frame.pixels[i + 1] !== 254 || frame.pixels[i + 2] !== 254) {
            nonBackground += 1;
        }
    }
    assert.ok(
        nonBackground > 50,
        `expected rendered text, got ${nonBackground} non-background pixels`,
    );
    doc.dispose();
    assert.strictEqual(doc.disposed, true);
    assert.throws(() => doc.render({ width: 10, height: 10 }), /disposed/);
    doc.dispose();
}

function testScrollAndHiDpi() {
    let html =
        "<style>html,body{margin:0;padding:0}body{background:#fffdf8;padding:16px;color:#18202c}" +
        "p{margin:0 0 12px;font-size:16px;line-height:1.5}</style>";
    for (let i = 1; i <= 40; i += 1) {
        html += `<p>Paragraph ${i}. A scrolling test document with enough content to extend below the viewport.</p>`;
    }
    const doc = litehtml.createDocument(html);
    const top = doc.render({ width: 360, height: 140 });
    assert.ok(top.contentHeight > top.height * 4, "expected a scrollable document");
    const topPixels = new Uint8Array(top.pixels);

    const scrolled = doc.render({ width: 360, height: 140, scrollTop: 90 });
    assert.strictEqual(scrolled.scrollTop, 90);
    assert.ok(
        pixelsDiffer(topPixels, scrolled.pixels) > 100,
        "scroll should change viewport pixels",
    );

    const clamped = doc.render({ width: 360, height: 140, scrollTop: 1e9 });
    assert.ok(Math.abs(clamped.scrollTop - (clamped.contentHeight - clamped.height)) < 0.01);
    assert.ok(pixelsDiffer(topPixels, clamped.pixels) > 100);

    const hidpi = doc.render({ width: 180, height: 70, scrollTop: 0, scale: 2 });
    assert.strictEqual(hidpi.width, 180);
    assert.strictEqual(hidpi.height, 70);
    assert.strictEqual(hidpi.pixelWidth, 360);
    assert.strictEqual(hidpi.pixelHeight, 140);
    assert.strictEqual(hidpi.pixels.length, 360 * 140 * 4);
    assert.ok(pixelsNonTransparent(hidpi) > 1000);
    doc.dispose();
}

function testLinksAndHover() {
    const doc = litehtml.createDocument(
        '<body style="margin:0"><a href="https://example.com/a" style="display:block;width:220px;height:44px;background:#dbeafe;cursor:pointer">Go to example</a></body>',
    );
    const frame = doc.render({ width: 320, height: 100 });
    assert.ok(frame.contentHeight > 0);
    assert.strictEqual(doc.click(24, 18), "https://example.com/a");
    assert.strictEqual(doc.click(280, 80), null);
    assert.strictEqual(doc.click(-1, 18), null);
    assert.strictEqual(doc.hover(24, 18), "pointer");
    assert.strictEqual(doc.hover(280, 80), "");
    doc.dispose();
}

function testTextSelection() {
    const html =
        "<style>html,body{margin:0;padding:0}body{font-size:16px;line-height:24px;" +
        "background:#fff;color:#111}p{margin:0}</style><p>Hello world</p><p>Second line</p>";
    const doc = litehtml.createDocument(html);
    const base = doc.render({ width: 300, height: 90 });
    const basePixels = new Uint8Array(base.pixels);
    assert.strictEqual(doc.hover(8, 12), "text");
    assert.strictEqual(doc.hover(250, 12), "text", "master CSS gives blocks a text cursor");
    assert.strictEqual(doc.selectionText(), "");

    assert.strictEqual(doc.selectAll(), true);
    assert.strictEqual(doc.selectionText(), "Hello world\nSecond line");
    const selected = doc.render({ width: 300, height: 90 });
    assert.ok(
        pixelsDiffer(basePixels, selected.pixels) > 100,
        "selection highlight should change rendered pixels",
    );
    assert.strictEqual(doc.clearSelection(), true);
    assert.strictEqual(doc.selectionText(), "");

    assert.strictEqual(doc.mouseDown(8, 12), true);
    doc.hover(70, 12);
    assert.strictEqual(doc.selectionText(), "Hello world");
    assert.strictEqual(doc.mouseUp(70, 12), null);
    assert.strictEqual(doc.selectionText(), "Hello world");

    doc.clearSelection();
    doc.mouseDown(70, 12);
    assert.strictEqual(doc.doubleClick(70, 12), true);
    doc.mouseUp(70, 12);
    assert.strictEqual(doc.selectionText(), "world");

    doc.clearSelection();
    doc.mouseDown(8, 12);
    doc.mouseUp(8, 12);
    assert.strictEqual(doc.selectionText(), "");
    doc.mouseDown(70, 12, litehtml.MouseModifier.Shift);
    doc.mouseUp(70, 12, litehtml.MouseModifier.Shift);
    assert.strictEqual(doc.selectionText(), "Hello world");

    doc.clearSelection();
    doc.mouseDown(70, 36);
    assert.strictEqual(doc.selectLine(70, 36), true);
    doc.hover(8, 12);
    assert.strictEqual(
        doc.selectionText(),
        "Second line",
        "a completed line selection must not follow pointer movement",
    );
    doc.mouseUp(70, 36);
    assert.strictEqual(doc.selectionText(), "Second line");

    assert.throws(() => doc.mouseDown(NaN, 1), /finite number/);
    assert.throws(() => doc.mouseUp(1, Infinity), /finite number/);
    assert.throws(() => doc.doubleClick(1, 1, 9), /modifiers/);
    assert.throws(() => doc.selectLine(1, Infinity), /finite number/);
    doc.setHtml(html);
    doc.render({ width: 300, height: 90 });
    assert.strictEqual(doc.selectionText(), "");
    doc.dispose();
}

function testSetHtmlAndValidation() {
    assert.throws(() => litehtml.createDocument(123), /HTML string/);
    assert.throws(() => litehtml.createDocument("<p>x</p>", { baseUrl: 7 }), /baseUrl/);
    const doc = litehtml.createDocument("<p>short</p>");
    assert.throws(() => doc.setHtml(123), /HTML string/);
    assert.throws(() => doc.render({ width: 0, height: 20 }), /greater than 0/);
    assert.throws(() => doc.render({ width: 20, height: NaN }), /finite number/);
    assert.throws(() => doc.render({ width: 20, height: 20, scale: 5 }), /at most 4/);
    assert.throws(() => doc.render({ width: 20, height: 20, scrollTop: NaN }), /finite number/);
    assert.throws(() => doc.click(NaN, 1), /finite number/);

    const first = doc.render({ width: 200, height: 80 });
    const firstPixels = new Uint8Array(first.pixels);
    assert.ok(pixelsNonTransparent(first) > 0);
    doc.setHtml(
        "<style>body{margin:0;background:#e0f2fe;padding:10px}div{height:300px}</style><div>tall</div>",
    );
    const second = doc.render({ width: 200, height: 80 });
    assert.ok(second.contentHeight > first.contentHeight);
    assert.ok(pixelsDiffer(firstPixels, second.pixels) > 100);
    assert.strictEqual(second.pixels.length, 200 * 80 * 4);
    doc[Symbol.dispose]();
    assert.strictEqual(doc.disposed, true);
}

function testPngExport() {
    const html =
        "<style>html,body{margin:0;padding:0}body{background:#123456;color:#fefefe;padding:14px}" +
        "h1{font-size:24px}p{font-size:16px}</style><h1>PNG export</h1><p>Rendered by LiteHTML.</p>";
    const doc = litehtml.createDocument(html);
    const viewport = doc.render({ width: 320, height: 180 });
    const viewportPixels = new Uint8Array(viewport.pixels);
    const viewportPng = doc.renderPng({ width: 320, height: 180 });
    assert.ok(viewportPng instanceof Uint8Array);
    assertPngPixelsMatch(viewportPng, viewportPixels, 320, 180);
    assert.deepStrictEqual(Array.from(viewportPng.subarray(0, 8)), PNG_SIGNATURE);

    const fullPng = doc.renderPng({ width: 300 });
    const full = decodePng(fullPng);
    assert.strictEqual(full.width, 300);
    assert.ok(full.height >= 1);
    const fullFrame = doc.render({ width: 300, height: full.height });
    assert.strictEqual(full.height, Math.ceil(fullFrame.contentHeight));
    assertPngPixelsMatch(fullPng, fullFrame.pixels, 300, full.height);

    const hidpi = decodePng(doc.renderPng({ width: 160, height: 90, scale: 2 }));
    assert.strictEqual(hidpi.width, 320);
    assert.strictEqual(hidpi.height, 180);

    const direct = litehtml.renderToPng(html, { width: 300 });
    assert.strictEqual(decodePng(direct).width, 300);
    assert.throws(() => litehtml.renderToPng(123, { width: 10 }), /HTML string/);
    assert.throws(() => doc.renderPng({}), /finite number/);
    assert.throws(() => doc.renderPng({ width: 100, fullPage: "yes" }), /boolean/);
    assert.throws(() => doc.renderPng(null), /object/);
    doc.dispose();
    assert.throws(() => doc.renderPng({ width: 100 }), /disposed/);
}

function testPremultipliedAndScrollShift() {
    let html =
        "<style>html,body{margin:0;padding:0}body{background:#fffdf8;padding:12px;color:#18202c}" +
        "h2{margin:0 0 8px;font-size:20px;color:#1d4ed8}" +
        "p{margin:0 0 10px;font-size:15px;line-height:1.45}</style>";
    for (let i = 1; i <= 30; i += 1) {
        html += `<h2>Section ${i}</h2><p>Paragraph ${i} with <strong>bold</strong>, <em>italic</em>, and <code>inline code</code>.</p>`;
    }

    // Compare scroll-shifted incremental renders against fresh full renders at the same scrollTop.
    const inc = litehtml.createDocument(html);
    const full = litehtml.createDocument(html);
    try {
        inc.render({ width: 360, height: 180, scrollTop: 0, scale: 2, premultiplied: true });
        for (const scroll of [24, 50, 12, 24.5, 110, 400, 10]) {
            const a = inc.render({
                width: 360,
                height: 180,
                scrollTop: scroll,
                scale: 2,
                premultiplied: true,
            });
            assert.strictEqual(a.premultiplied, true);
            const aCopy = new Uint8Array(a.pixels);
            // Force a fresh non-shifted render on `full` by resetting HTML.
            full.setHtml(html);
            const b = full.render({
                width: 360,
                height: 180,
                scrollTop: scroll,
                scale: 2,
                premultiplied: true,
            });
            assert.strictEqual(
                pixelsDiffer(aCopy, b.pixels),
                0,
                `scroll-shifted premultiplied frame at scrollTop=${scroll} must match full render`,
            );
        }

        // Switching between premultiplied and straight alpha must work cleanly.
        const straight = inc.render({
            width: 360,
            height: 180,
            scrollTop: 10,
            scale: 2,
            premultiplied: false,
        });
        assert.strictEqual(straight.premultiplied, false);
        assert.throws(
            () => inc.render({ width: 100, height: 50, premultiplied: "yes" }),
            /boolean/,
        );

        // Straight-alpha scroll-shifting must also match full render pixel-for-pixel.
        const sInc = litehtml.createDocument(html);
        try {
            sInc.render({ width: 360, height: 180, scrollTop: 0, scale: 2 });
            const sa = new Uint8Array(
                sInc.render({ width: 360, height: 180, scrollTop: 37, scale: 2 }).pixels,
            );
            full.setHtml(html);
            const sb = full.render({ width: 360, height: 180, scrollTop: 37, scale: 2 });
            assert.strictEqual(
                pixelsDiffer(sa, sb.pixels),
                0,
                "scroll-shifted straight-alpha frame must match full render",
            );
        } finally {
            sInc.dispose();
        }
    } finally {
        inc.dispose();
        full.dispose();
    }
}

testBasicFrame();
testScrollAndHiDpi();
testLinksAndHover();
testTextSelection();
testSetHtmlAndValidation();
testPngExport();
testPremultipliedAndScrollShift();
console.log("litehtml native tests: PASS");
