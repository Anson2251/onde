"use strict";

// Headless unit tests for Onde-CSS-1 subset parser, var() resolver, stylesheet matching,
// and reactive CSS-in-JS Proxy (ADR-0018).

const assert = require("assert");
const css = require("../lib/css");

// 1. Color parsing
assert.deepStrictEqual(css.parseColor("#abc"), { r: 170, g: 187, b: 204, a: 255 });
assert.deepStrictEqual(css.parseColor("#abcd"), { r: 170, g: 187, b: 204, a: 221 });
assert.deepStrictEqual(css.parseColor("#2563eb"), { r: 37, g: 99, b: 235, a: 255 });
assert.deepStrictEqual(css.parseColor("#2563eb80"), { r: 37, g: 99, b: 235, a: 128 });
assert.deepStrictEqual(css.parseColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 255 });
assert.deepStrictEqual(css.parseColor("rgba(10, 20, 30, 0.5)"), { r: 10, g: 20, b: 30, a: 128 });
assert.deepStrictEqual(css.parseColor("rgb(10 20 30 / 50%)"), { r: 10, g: 20, b: 30, a: 128 });
assert.deepStrictEqual(css.parseColor("transparent"), { r: 0, g: 0, b: 0, a: 0 });
assert.deepStrictEqual(
    css.parseColor("currentColor", { r: 12, g: 34, b: 56, a: 255 }),
    { r: 12, g: 34, b: 56, a: 255 },
);
assert.strictEqual(css.formatIupColor({ r: 37, g: 99, b: 235, a: 255 }), "37 99 235");
assert.strictEqual(css.formatIupColor({ r: 37, g: 99, b: 235, a: 128 }), "37 99 235 128");

// 2. Contrast & luminance math
assert.deepStrictEqual(css.contrastColor({ r: 0, g: 0, b: 0, a: 255 }), { r: 255, g: 255, b: 255, a: 255 });
assert.deepStrictEqual(css.contrastColor({ r: 255, g: 255, b: 255, a: 255 }), { r: 0, g: 0, b: 0, a: 255 });

// 3. Gradient parsing (with implicit stop distribution)
const lin = css.parseBackground("linear-gradient(135deg, #000000, #808080, #ffffff)");
assert.strictEqual(lin.type, "linear");
assert.strictEqual(lin.angle, 135);
assert.strictEqual(lin.stops.length, 3);
assert.strictEqual(lin.stops[0].offset, 0);
assert.strictEqual(lin.stops[1].offset, 0.5);
assert.strictEqual(lin.stops[2].offset, 1);

const dirLin = css.parseBackground("linear-gradient(to right, #ff0000 10%, #0000ff 90%)");
assert.strictEqual(dirLin.angle, 90);
assert.strictEqual(dirLin.stops[0].offset, 0.1);
assert.strictEqual(dirLin.stops[1].offset, 0.9);

const rad = css.parseBackground("radial-gradient(#ffffff, rgba(0, 0, 0, 0.5))");
assert.strictEqual(rad.type, "radial");
assert.strictEqual(rad.stops.length, 2);
assert.strictEqual(rad.stops[1].color.a, 128);

// 4. Shorthands: padding, border, radius, cursor
assert.deepStrictEqual(css.parsePadding(8), [8, 8, 8, 8]);
assert.deepStrictEqual(css.parsePadding("8px 16px"), [8, 16, 8, 16]);
assert.deepStrictEqual(css.parsePadding("4px 8px 12px 16px"), [4, 8, 12, 16]);
assert.deepStrictEqual(css.parsePadding([6, 12]), [6, 12, 6, 12]);
assert.strictEqual(css.parseRadius("50%", 100, 40), 20);
assert.strictEqual(css.parseRadius("9999px", 100, 40), 20);
assert.strictEqual(css.parseRadius("8px", 100, 40), 8);
assert.strictEqual(css.mapCursor("pointer"), "HAND");
assert.strictEqual(css.mapCursor("text"), "TEXT");
assert.strictEqual(css.mapCursor("not-allowed"), "NO");
assert.strictEqual(css.unmapCursor("HAND"), "pointer");
assert.strictEqual(css.unmapCursor("ARROW"), "default");
assert.strictEqual(css.unmapCursor("TEXT"), "text");
assert.strictEqual(css.unmapCursor("IBEAM"), "text");
assert.strictEqual(css.unmapCursor("MOVE"), "move");
assert.strictEqual(css.unmapCursor("CROSS"), "crosshair");
assert.strictEqual(css.unmapCursor("NO"), "not-allowed");
assert.strictEqual(css.unmapCursor(null), "default");

const bd = css.parseBorderShorthand("2px dashed rgba(255, 0, 0, 0.5)");
assert.strictEqual(bd.width, 2);
assert.strictEqual(bd.style, "dashed");
assert.deepStrictEqual(bd.color, { r: 255, g: 0, b: 0, a: 128 });

// 5. var() recursion, nested fallback with commas, and cycle guard
const vars = {
    "--a": "var(--b)",
    "--b": "#2563eb",
    "--cyc1": "var(--cyc2)",
    "--cyc2": "var(--cyc1)",
};
const lookup = (k) => vars[k];
assert.strictEqual(css.resolveVars("1px solid var(--a)", lookup), "1px solid #2563eb");
assert.strictEqual(
    css.resolveVars("var(--missing, rgba(1, 2, 3, 0.5))", lookup),
    "rgba(1, 2, 3, 0.5)",
);
assert.strictEqual(css.resolveVars("var(--cyc1, #abcdef)", lookup), "#abcdef");

// 6. styleSheet() grammar: comments, :root, @media, surface, #id, .class, specificity, recovery
const sheet = css.styleSheet(`
    /* comment */
    :root {
        --brand: #2563eb;
    }
    @media (prefers-color-scheme: dark) {
        :root { --brand: #60a5fa; }
        .card { background: #1e293b; }
    }
    surface { border-radius: 4px; }
    .btn { background: var(--brand); color: #fff; border-radius: 6px; padding: 8px 16px; }
    .btn.pill { border-radius: 9999px; }
    .btn:hover { background: #1d4ed8; }
    #deploy-btn { background: #10b981; }
    #deploy-btn:hover { background: #059669; }
    .ignored > .combinator { color: red; }
    @unknown { .nope { color: red; } }
`);

assert.strictEqual(sheet.rootVars["--brand"], "#2563eb");
assert.strictEqual(sheet.darkRootVars["--brand"], "#60a5fa");

const mockTheme = {
    isDark: false,
    _sheets: [sheet],
    _appVars: {},
    getVar(k) {
        if (k === "--sys-fg") return "#000000";
        if (k === "--sys-font-family") return "Helvetica";
        if (k === "--sys-font-size") return "13px";
        return sheet.rootVars[k];
    },
};

// Class matches & specificity (#deploy-btn beats .btn)
const btnResolved = css.computeSurfaceStyle({
    name: "",
    className: "btn pill",
    state: { hover: false, active: false, checked: false, focused: false, disabled: false },
    styleLayers: [],
    localSheet: null,
    theme: mockTheme,
});
assert.deepStrictEqual(btnResolved.background.color, { r: 37, g: 99, b: 235, a: 255 });
assert.strictEqual(btnResolved.borderRadiusRaw, "9999px");

const idResolved = css.computeSurfaceStyle({
    name: "deploy-btn",
    className: "btn",
    state: { hover: true, active: false, checked: false, focused: false, disabled: false },
    styleLayers: [],
    localSheet: null,
    theme: mockTheme,
});
assert.deepStrictEqual(idResolved.background.color, { r: 5, g: 150, b: 105, a: 255 });

// Dark mode @media activation
mockTheme.isDark = true;
const darkCard = css.computeSurfaceStyle({
    name: "",
    className: "card",
    state: { hover: false, active: false, checked: false, focused: false, disabled: false },
    styleLayers: [],
    localSheet: null,
    theme: mockTheme,
});
assert.deepStrictEqual(darkCard.background.color, { r: 30, g: 41, b: 59, a: 255 });

// 7. Reactive CSS-in-JS Proxy coalescing + shared reactiveStyle fan-out
(async () => {
    let ownedHits = 0;
    const owned = css.createOwnedReactiveStyle(
        { background: "#111", ":hover": { background: "#222" } },
        () => {
            ownedHits += 1;
        },
    );
    // Multiple synchronous writes coalesce into 1 microtask notification
    owned.proxy.background = "#333";
    owned.proxy["border-radius"] = 10;
    owned.proxy[":hover"].background = "#444";
    assert.strictEqual(owned.proxy.borderRadius, 10);
    assert.strictEqual(ownedHits, 0);
    await Promise.resolve();
    assert.strictEqual(ownedHits, 1);

    // No-op write does not notify
    owned.proxy.background = "#333";
    await Promise.resolve();
    assert.strictEqual(ownedHits, 1);

    // Shared reactiveStyle notifies all subscribers
    const shared = css.reactiveStyle({ background: "#000" });
    assert.strictEqual(css.isReactiveStyle(shared), true);
    let subA = 0;
    let subB = 0;
    const offA = css.subscribeReactiveStyle(shared, () => (subA += 1));
    const offB = css.subscribeReactiveStyle(shared, () => (subB += 1));
    shared.background = "#fff";
    await Promise.resolve();
    assert.strictEqual(subA, 1);
    assert.strictEqual(subB, 1);

    offA();
    shared.color = "#123456";
    await Promise.resolve();
    assert.strictEqual(subA, 1);
    assert.strictEqual(subB, 2);
    offB();

    // 8. Outline standalone outlineWidth / outlineStyle falls back to fgColor
    const baseState = { hover: false, active: false, checked: false, focused: true, disabled: false };
    const outWidthOnly = css.computeSurfaceStyle({
        name: "",
        className: "",
        state: baseState,
        styleLayers: [{ color: "#123456", outlineWidth: 2, outlineOffset: 4 }],
        localSheet: null,
        theme: mockTheme,
    });
    assert.strictEqual(outWidthOnly.outline.width, 2);
    assert.strictEqual(outWidthOnly.outline.style, "solid");
    assert.strictEqual(outWidthOnly.outline.offset, 4);
    assert.deepStrictEqual(outWidthOnly.outline.color, { r: 0x12, g: 0x34, b: 0x56, a: 255 });

    const outStyleOnly = css.computeSurfaceStyle({
        name: "",
        className: "",
        state: baseState,
        styleLayers: [{ color: "#abcdef", outlineStyle: "dashed" }],
        localSheet: null,
        theme: mockTheme,
    });
    assert.strictEqual(outStyleOnly.outline.width, 1);
    assert.strictEqual(outStyleOnly.outline.style, "dashed");
    assert.deepStrictEqual(outStyleOnly.outline.color, { r: 0xab, g: 0xcd, b: 0xef, a: 255 });

    // 9. background vs backgroundColor cascade & declaration order
    const bgSheet = css.styleSheet(`
        .grad-then-color { background: linear-gradient(90deg, #ff0000, #0000ff); }
        .grad-then-color:hover { background-color: #00ff00; }
        .color-then-grad { background-color: #00ff00; }
        .color-then-grad:hover { background: linear-gradient(0deg, #ff0000, #0000ff); }
        .same-rule { background: #ff0000; background-color: #00ff00; background: #0000ff; }
    `);
    const bgTheme = { ...mockTheme, isDark: false, _sheets: [bgSheet] };
    const hoverState = { hover: true, active: false, checked: false, focused: false, disabled: false };
    const idleState = { hover: false, active: false, checked: false, focused: false, disabled: false };

    const gtcHover = css.computeSurfaceStyle({
        name: "",
        className: "grad-then-color",
        state: hoverState,
        styleLayers: [],
        localSheet: null,
        theme: bgTheme,
    });
    assert.strictEqual(gtcHover.background.type, "solid");
    assert.deepStrictEqual(gtcHover.background.color, { r: 0, g: 255, b: 0, a: 255 });

    const ctgHover = css.computeSurfaceStyle({
        name: "",
        className: "color-then-grad",
        state: hoverState,
        styleLayers: [],
        localSheet: null,
        theme: bgTheme,
    });
    assert.strictEqual(ctgHover.background.type, "linear");
    assert.strictEqual(ctgHover.background.angle, 0);

    const sameRuleRes = css.computeSurfaceStyle({
        name: "",
        className: "same-rule",
        state: idleState,
        styleLayers: [],
        localSheet: null,
        theme: bgTheme,
    });
    assert.deepStrictEqual(sameRuleRes.background.color, { r: 0, g: 0, b: 255, a: 255 });

    // Inline layer backgroundColor overrides earlier sheet background
    const inlineOverride = css.computeSurfaceStyle({
        name: "",
        className: "grad-then-color",
        state: idleState,
        styleLayers: [{ backgroundColor: "#112233" }],
        localSheet: null,
        theme: bgTheme,
    });
    assert.strictEqual(inlineOverride.background.type, "solid");
    assert.deepStrictEqual(inlineOverride.background.color, { r: 0x11, g: 0x22, b: 0x33, a: 255 });

    // Reactive style mutation order: later write between background and backgroundColor wins
    const reactBg = css.reactiveStyle({ background: "#ff0000", backgroundColor: "#00ff00" });
    let rBg = css.computeSurfaceStyle({
        name: "",
        className: "",
        state: idleState,
        styleLayers: [reactBg],
        localSheet: null,
        theme: bgTheme,
    });
    assert.deepStrictEqual(rBg.background.color, { r: 0, g: 255, b: 0, a: 255 });
    reactBg.background = "#0000ff";
    rBg = css.computeSurfaceStyle({
        name: "",
        className: "",
        state: idleState,
        styleLayers: [reactBg],
        localSheet: null,
        theme: bgTheme,
    });
    assert.deepStrictEqual(rBg.background.color, { r: 0, g: 0, b: 255, a: 255 });

    // 10. Cross-stylesheet specificity cascade
    const sheetEarly = css.styleSheet(`
        #hero { background: #10b981; }
        .btn:hover { background: #1d4ed8; }
        .btn { background: #ef4444; }
    `);
    const sheetLate = css.styleSheet(`
        surface { background: #ffffff; }
        .btn { background: #64748b; }
    `);
    const multiSheetTheme = { ...mockTheme, isDark: false, _sheets: [sheetEarly, sheetLate] };

    // #hero in earlier sheet beats .btn and surface in later sheet
    const heroCross = css.computeSurfaceStyle({
        name: "hero",
        className: "btn",
        state: idleState,
        styleLayers: [],
        localSheet: null,
        theme: multiSheetTheme,
    });
    assert.deepStrictEqual(heroCross.background.color, { r: 16, g: 185, b: 129, a: 255 });

    // .btn:hover in earlier sheet beats .btn in later sheet
    const hoverCross = css.computeSurfaceStyle({
        name: "",
        className: "btn",
        state: hoverState,
        styleLayers: [],
        localSheet: null,
        theme: multiSheetTheme,
    });
    assert.deepStrictEqual(hoverCross.background.color, { r: 29, g: 78, b: 216, a: 255 });

    // Equal specificity (.btn) in later sheet still beats .btn in earlier sheet
    const tieCross = css.computeSurfaceStyle({
        name: "",
        className: "btn",
        state: idleState,
        styleLayers: [],
        localSheet: null,
        theme: multiSheetTheme,
    });
    assert.deepStrictEqual(tieCross.background.color, { r: 100, g: 116, b: 139, a: 255 });

    console.log("css.test.js: PASS");
})();
