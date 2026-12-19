"use strict";

// Headless native tests for gui.canvas, DrawContext, gui.theme (--sys-* + appearance switching),
// gui.surface (reactive style Proxy, #name / .class CSS, auto-sizing, SVG icons), and h.surface MVU.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const gui = require("..");
const { h } = gui;

async function main() {
    gui.open();

    // 1. Live system theme tokens & Light/Dark appearance switching
    assert.ok(gui.theme.getVar("--sys-bg"), "--sys-bg should be populated");
    assert.ok(gui.theme.getVar("--sys-fg"), "--sys-fg should be populated");
    assert.ok(gui.theme.getVar("--sys-accent"), "--sys-accent should be populated");
    assert.ok(gui.theme.getVar("--sys-accent-fg"), "--sys-accent-fg should be derived");
    assert.ok(gui.theme.getVar("--sys-border"), "--sys-border should be derived");
    assert.strictEqual(gui.theme.getVar("--sys-radius"), "6px");

    let themeChanges = 0;
    const offTheme = gui.theme.onChange(() => {
        themeChanges += 1;
    });
    const prevAppearance = gui.theme.appearance;
    gui.theme.appearance = "dark";
    assert.strictEqual(gui.theme.isDark, true);
    const darkBg = gui.theme.getVar("--sys-bg");
    gui.theme.appearance = "light";
    assert.strictEqual(gui.theme.isDark, false);
    const lightBg = gui.theme.getVar("--sys-bg");
    assert.notStrictEqual(darkBg, lightBg, "light and dark --sys-bg should differ");
    await Promise.resolve();
    assert.ok(themeChanges >= 1, "theme onChange should fire on appearance update");
    gui.theme.appearance = prevAppearance;
    offTheme();

    assert.throws(() => {
        gui.theme.appearance = "neon";
    }, TypeError);

    // 2. gui.theme.addCss & addCssFile
    const tmpCss = path.join(os.tmpdir(), `onde-gui-test-${process.pid}.css`);
    fs.writeFileSync(
        tmpCss,
        `
        :root { --file-brand: #0ea5e9; }
        #hero-btn { background: var(--file-brand); color: #fff; border-radius: 10px; padding: 8px 16px; }
        .pill-chip { border-radius: 9999px; padding: 6px 14px; }
    `,
    );
    const removeFileCss = gui.theme.addCssFile(tmpCss);
    assert.strictEqual(gui.theme.getVar("--file-brand"), "#0ea5e9");
    fs.unlinkSync(tmpCss);

    // 3. Low-level gui.canvas + DrawContext + SVG + blitRGBA + error safety
    let drawCalls = 0;
    let measured = null;
    const pixels = new Uint8Array(4 * 4 * 4);
    pixels.fill(200);

    const c = gui.canvas({
        size: "120x80",
        onDraw(g, ev) {
            drawCalls += 1;
            g.clearParent();
            g.fillStyle = "#2563eb";
            g.fillRoundRect(4, 4, ev.width - 8, ev.height - 8, 8);
            g.linearGradient(8, 8, 40, 20, 135, [
                { offset: 0, color: "#60a5fa" },
                { offset: 1, color: "#1d4ed8" },
            ]);
            g.fillStyle = "#ffffff";
            g.fillSvgPath("M12 2L4 20l8-4 8 4z", { x: 10, y: 10, size: 16, viewBox: 24 });
            g.blitRGBA(pixels, 32, 10, 16, 16, 4, 4);
            g.blitRGBA(pixels, 50, 10, 16, 16, 4, 4, { premultiplied: true });
            measured = g.measureText("Hello", "Helvetica, 13");
            g.fillText("Hello", 56, 12);
        },
    });

    // 4. Imperative gui.surface: auto-sizing, #name CSS, reactive style Proxy, shared reactiveStyle
    let surfacePaints = 0;
    const shared = gui.reactiveStyle({
        background: "var(--sys-surface)",
        color: "var(--sys-surface-fg)",
        border: "1px solid var(--sys-border)",
        borderRadius: 8,
        padding: "8px 16px",
        ":hover": { background: "var(--sys-hover-bg)" },
    });

    const heroBtn = gui.surface({
        name: "hero-btn",
        text: "Deploy Now",
        icon: "M12 2L4 20l8-4 8 4z",
        onPaint() {
            surfacePaints += 1;
        },
    });
    assert.strictEqual(heroBtn.name, "hero-btn");
    assert.strictEqual(heroBtn.get("NAME"), "hero-btn");
    // Auto-sized RASTERSIZE should be non-empty positive WxH
    const initialSize = heroBtn.get("RASTERSIZE");
    assert.ok(/^\d+x\d+$/.test(initialSize), `expected auto RASTERSIZE, got "${initialSize}"`);

    const sharedA = gui.surface({ text: "Shared A", style: shared });
    const sharedB = gui.surface({ text: "Shared B", style: shared });

    const ownedBtn = gui.surface({
        text: "Owned",
        style: {
            background: "#2563eb",
            color: "#ffffff",
            padding: "6px 12px",
            ":hover": { background: "#1d4ed8" },
        },
    });

    const dlg = gui.dialog({
        title: "Canvas & Surface Test",
        size: "400x300",
        children: [gui.vbox([c, heroBtn, sharedA, sharedB, ownedBtn], { gap: 8, margin: "10x10" })],
    });
    dlg.map();
    dlg.refresh();

    // Paint canvas explicitly and verify DrawContext ran cleanly
    c.paintNow();
    assert.strictEqual(drawCalls, 1);
    assert.ok(measured && measured.width > 0 && measured.height > 0, "measureText should return >0");

    // Verify DrawContext balances IupDrawEnd even if onDraw throws
    const prevDraw = c.onDraw;
    c.onDraw = () => {
        throw new Error("boom");
    };
    assert.throws(() => c.paintNow(), /boom/);
    c.onDraw = prevDraw;
    c.paintNow();
    assert.strictEqual(drawCalls, 2, "canvas should keep painting cleanly after onDraw throw");

    // Flush initial map/theme microtasks, then test reactive style Proxy mutation coalescing
    await Promise.resolve();
    await Promise.resolve();
    const paintsBefore = surfacePaints;
    heroBtn.style.padding = "12px 24px";
    heroBtn.style.background = "#10b981";
    heroBtn.style["border-radius"] = 12;
    await Promise.resolve(); // style proxy microtask
    await Promise.resolve(); // canvas redraw microtask
    assert.strictEqual(
        surfacePaints,
        paintsBefore + 1,
        "multiple reactive style writes should coalesce into 1 repaint",
    );

    // Owned style mutation is isolated from original object; shared reactiveStyle fans out
    let sharedAPaints = 0;
    let sharedBPaints = 0;
    sharedA.onPaint = () => (sharedAPaints += 1);
    sharedB.onPaint = () => (sharedBPaints += 1);
    await Promise.resolve();
    sharedAPaints = 0;
    sharedBPaints = 0;
    shared.borderRadius = "9999px";
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(sharedAPaints, 1, "shared reactiveStyle should repaint surface A");
    assert.strictEqual(sharedBPaints, 1, "shared reactiveStyle should repaint surface B");

    // Owned nested pseudo-state mutation works
    ownedBtn.style[":hover"].background = "#000000";
    assert.strictEqual(ownedBtn.style[":hover"].background, "#000000");

    dlg.destroy();
    removeFileCss();

    // 5. Declarative MVU h.surface & h.canvas mount / patch / destroy
    const mvuApp = gui.app({
        show: false,
        handleSignals: false,
        init: () => ({ count: 0, checked: false, label: "Save" }),
        update(model, msg) {
            if (msg.type === "inc") return { ...model, count: model.count + 1 };
            if (msg.type === "toggle") return { ...model, checked: !model.checked };
            return model;
        },
        view(model, ctx) {
            return h.dialog({ title: "MVU Surface", size: "320x200" }, [
                h.vbox({ gap: 8, margin: "10x10" }, [
                    h.surface(`${model.label} (${model.count})`, {
                        name: "mvu-save",
                        checkable: true,
                        checked: model.checked,
                        style: {
                            background: model.checked ? "#10b981" : "var(--sys-accent)",
                            color: "#ffffff",
                            borderRadius: 8,
                            padding: "8px 16px",
                        },
                        onClick: () => ctx.send({ type: "inc" }),
                    }),
                    h.canvas({
                        size: "120x40",
                        onDraw(g, ev) {
                            g.clear("#1e293b");
                            g.fillStyle = "#38bdf8";
                            g.fillRect(4, 4, ev.width - 8, ev.height - 8);
                        },
                    }),
                ]),
            ]);
        },
    });
    mvuApp.mount.root.map();
    mvuApp.send({ type: "inc" });
    mvuApp.send({ type: "toggle" });
    await Promise.resolve();
    assert.strictEqual(mvuApp.getModel().count, 1);
    assert.strictEqual(mvuApp.getModel().checked, true);

    mvuApp.quit(0);
    const code = await mvuApp.done;
    assert.strictEqual(code, 0);

    // 6. Round 1 regressions
    gui.open();
    const { symbols } = require("../lib/binding");
    const { state: evState, handleKey } = require("../lib/events");
    const { DrawContext } = require("../lib/canvas");

    // 6a. Destroying a dialog recursively tears down descendant surfaces/containers & unsubscribes
    //     from gui.theme and shared gui.reactiveStyle (no UAF or leaked closures).
    let leakedPaints = 0;
    const sharedAfterDestroy = gui.reactiveStyle({ background: "#2563eb", color: "#ffffff" });
    const childSurf = gui.surface({
        text: "Leaked?",
        style: sharedAfterDestroy,
        onClick: () => {},
        onPaint: () => {
            leakedPaints += 1;
        },
    });
    const childBox = gui.vbox([childSurf]);
    const parentDlg = gui.dialog({ title: "Destroy Teardown", size: "240x120", children: [childBox] });
    parentDlg.map();
    const surfKey = handleKey(childSurf.handle);
    const boxKey = handleKey(childBox.handle);
    const surfClosures = Array.from(childSurf._raw.closureIds.values());
    assert.ok(evState.byHandle.has(surfKey));
    assert.ok(evState.byHandle.has(boxKey));
    assert.ok(surfClosures.length > 0);

    parentDlg.destroy();
    assert.strictEqual(parentDlg.destroyed, true);
    assert.strictEqual(childBox.destroyed, true);
    assert.strictEqual(childSurf.destroyed, true);
    assert.strictEqual(evState.byHandle.has(surfKey), false);
    assert.strictEqual(evState.byHandle.has(boxKey), false);
    for (const cid of surfClosures) {
        assert.strictEqual(evState.closures.has(cid), false, "descendant closure should be cleared");
    }

    // Mutate theme & shared reactiveStyle after dialog destroy; must not touch freed handles or paint.
    leakedPaints = 0;
    sharedAfterDestroy.background = "#ef4444";
    gui.theme.setVars({ "--after-destroy-test": "#10b981" });
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(leakedPaints, 0, "destroyed surface must not repaint on theme/style mutation");
    gui.theme.setVars({ "--after-destroy-test": null });

    // 6b. linearGradient 0deg / NaN / undefined & DrawContext.scale(0, ...)
    const capturedAngles = [];
    const origLinGrad = symbols.gui_draw_linear_gradient_stops;
    symbols.gui_draw_linear_gradient_stops = (_h, _x1, _y1, _x2, _y2, angle) => {
        capturedAngles.push(angle);
    };
    const capturedScales = [];
    const origScale = symbols.IupDrawScale;
    symbols.IupDrawScale = (_h, sx, sy) => {
        capturedScales.push([sx, sy]);
    };
    try {
        const mockCtx = new DrawContext(null, 100, 50);
        const stops = [
            { offset: 0, color: "#000000" },
            { offset: 1, color: "#ffffff" },
        ];
        mockCtx.linearGradient(0, 0, 100, 50, 0, stops);
        mockCtx.linearGradient(0, 0, 100, 50, 90, stops);
        mockCtx.linearGradient(0, 0, 100, 50, 180, stops);
        mockCtx.linearGradient(0, 0, 100, 50, undefined, stops);
        mockCtx.linearGradient(0, 0, 100, 50, Number.NaN, stops);
        assert.deepStrictEqual(capturedAngles, [90, 0, -90, -90, -90]);

        mockCtx.scale(0, 0);
        mockCtx.scale(0, 2.5);
        mockCtx.scale(Number.NaN, undefined);
        assert.deepStrictEqual(capturedScales, [
            [0, 0],
            [0, 2.5],
            [1, 1],
        ]);
    } finally {
        symbols.gui_draw_linear_gradient_stops = origLinGrad;
        symbols.IupDrawScale = origScale;
    }

    // 6c. canvas.cursor read/write symmetry & transparent MVU updates/drops
    const curCanvas = gui.canvas({ size: "60x40", cursor: "pointer", transparent: true });
    assert.strictEqual(curCanvas.cursor, "pointer");
    assert.strictEqual(curCanvas.get("CURSOR"), "HAND");
    curCanvas.cursor = "text";
    assert.strictEqual(curCanvas.cursor, "text");
    curCanvas.cursor = "not-allowed";
    assert.strictEqual(curCanvas.cursor, "not-allowed");
    curCanvas.cursor = "default";
    assert.strictEqual(curCanvas.cursor, "default");
    assert.strictEqual(curCanvas.transparent, true);
    curCanvas.transparent = false;
    assert.strictEqual(curCanvas.transparent, false);
    assert.strictEqual(curCanvas.get("_ONDE_TRANSPARENT"), undefined);
    curCanvas.destroy();

    const canvasRef = { current: null };
    const cMount = gui.mount(
        h.dialog({ title: "Canvas Transparent" }, [
            h.canvas({ ref: canvasRef, size: "60x40", transparent: true }),
        ]),
    );
    assert.strictEqual(canvasRef.current.transparent, true);
    assert.strictEqual(canvasRef.current.get("_ONDE_TRANSPARENT"), "YES");
    cMount.update(
        h.dialog({ title: "Canvas Transparent" }, [
            h.canvas({ ref: canvasRef, size: "60x40", transparent: false }),
        ]),
    );
    assert.strictEqual(canvasRef.current.transparent, false);
    assert.strictEqual(canvasRef.current.get("_ONDE_TRANSPARENT"), undefined);
    cMount.update(
        h.dialog({ title: "Canvas Transparent" }, [
            h.canvas({ ref: canvasRef, size: "60x40", transparent: true }),
        ]),
    );
    assert.strictEqual(canvasRef.current.transparent, true);
    // Drop transparent prop
    cMount.update(
        h.dialog({ title: "Canvas Transparent" }, [h.canvas({ ref: canvasRef, size: "60x40" })]),
    );
    assert.strictEqual(canvasRef.current.transparent, false);
    assert.strictEqual(canvasRef.current.get("_ONDE_TRANSPARENT"), undefined);
    cMount.destroy();

    // 6d. IupRefresh must never be called inside active IupDrawBegin/IupDrawEnd,
    //     focus outlineOffset is applied & clamped, and user focus/hover/map listeners chain cleanly
    let drawDepth = 0;
    let refreshInsideDraw = false;
    const origDrawBegin = symbols.IupDrawBegin;
    const origDrawEnd = symbols.IupDrawEnd;
    const origRefresh = symbols.IupRefresh;
    symbols.IupDrawBegin = (h) => {
        drawDepth += 1;
        return origDrawBegin(h);
    };
    symbols.IupDrawEnd = (h) => {
        try {
            return origDrawEnd(h);
        } finally {
            drawDepth -= 1;
        }
    };
    symbols.IupRefresh = (h) => {
        if (drawDepth > 0) refreshInsideDraw = true;
        return origRefresh(h);
    };

    const strokeRects = [];
    const origStrokeRect = DrawContext.prototype.strokeRect;
    DrawContext.prototype.strokeRect = function (x, y, w, h) {
        strokeRects.push({ x, y, w, h, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth });
        return origStrokeRect.call(this, x, y, w, h);
    };

    let focusHits = 0;
    let blurHits = 0;
    let enterHits = 0;
    let leaveHits = 0;
    let mapHits = 0;
    try {
        const focusSurf = gui.surface({
            text: "Focusable",
            size: "100x40",
            style: {
                color: "#112233",
                outlineWidth: 2,
                outlineOffset: 4,
            },
            onFocus: () => (focusHits += 1),
            onBlur: () => (blurHits += 1),
            onPointerEnter: () => (enterHits += 1),
            onPointerLeave: () => (leaveHits += 1),
            onMap: () => (mapHits += 1),
        });
        const fDlg = gui.dialog({ title: "Focus & Draw", size: "220x120", children: [focusSurf] });
        fDlg.map();
        fDlg.refresh();

        // Invoke registered surface callbacks directly from closure table to test state machine + chaining
        const callCb = (el, cbName) => {
            const cid = el._raw.closureIds.get(cbName);
            assert.ok(cid !== undefined, `expected ${cbName} closure to remain registered`);
            evState.closures.get(cid)({ target: el, callback: cbName });
        };

        callCb(focusSurf, "MAP_CB");
        assert.strictEqual(mapHits, 1);

        callCb(focusSurf, "ENTERWINDOW_CB");
        assert.strictEqual(focusSurf.state.hover, true);
        assert.strictEqual(enterHits, 1);

        callCb(focusSurf, "LEAVEWINDOW_CB");
        assert.strictEqual(focusSurf.state.hover, false);
        assert.strictEqual(leaveHits, 1);

        callCb(focusSurf, "GETFOCUS_CB");
        assert.strictEqual(focusSurf.state.focused, true);
        assert.strictEqual(focusHits, 1);

        // Paint while focused: verify outlineOffset=4 insets by halfStroke(1)+4=5 and uses fgColor
        strokeRects.length = 0;
        focusSurf.paintNow();
        assert.strictEqual(refreshInsideDraw, false, "IupRefresh must not run inside IupDrawBegin/End");
        assert.strictEqual(strokeRects.length, 1);
        assert.strictEqual(strokeRects[0].x, 5);
        assert.strictEqual(strokeRects[0].y, 5);
        assert.deepStrictEqual(strokeRects[0].strokeStyle, { r: 0x11, g: 0x22, b: 0x33, a: 255 });

        // Huge outlineOffset must be safely clamped within bounds (rw > 0 && rh > 0)
        focusSurf.style.outlineOffset = 500;
        strokeRects.length = 0;
        focusSurf.paintNow();
        assert.strictEqual(strokeRects.length, 1);
        assert.ok(strokeRects[0].w > 0 && strokeRects[0].h > 0, "outline must remain within bounds");

        // Imperative .on() / .off() must chain without clobbering internal state machine
        let focusHits2 = 0;
        focusSurf.on("focus", () => (focusHits2 += 1));
        callCb(focusSurf, "KILLFOCUS_CB");
        assert.strictEqual(focusSurf.state.focused, false);
        assert.strictEqual(blurHits, 1);
        callCb(focusSurf, "GETFOCUS_CB");
        assert.strictEqual(focusSurf.state.focused, true);
        assert.strictEqual(focusHits2, 1);
        focusSurf.off("focus");
        callCb(focusSurf, "KILLFOCUS_CB");
        callCb(focusSurf, "GETFOCUS_CB");
        assert.strictEqual(focusSurf.state.focused, true, "off('focus') must preserve internal focus state");
        assert.strictEqual(focusHits2, 1);

        // Also verify unmapped-then-first-paint surface does not call IupRefresh inside IupDrawBegin/End
        const autoSurf = gui.surface({ text: "Auto Sized Label" });
        const autoDlg = gui.dialog({ title: "Auto Draw", size: "220x100", children: [autoSurf] });
        autoDlg.map();
        autoDlg.refresh();
        autoSurf.paintNow();
        assert.strictEqual(refreshInsideDraw, false, "first paint must not call IupRefresh inside draw");

        // Dynamic explicit size on surface (add then clear resumes auto-sizing)
        autoSurf.size = "210x44";
        autoSurf.text = "Much Longer Text Content Here";
        assert.strictEqual(autoSurf.get("USERSIZE"), "210x44");
        autoSurf.size = null;
        assert.notStrictEqual(autoSurf.get("USERSIZE"), "210x44");
        assert.ok(/^\d+x\d+$/.test(autoSurf.get("RASTERSIZE")));

        autoDlg.destroy();
        fDlg.destroy();
    } finally {
        symbols.IupDrawBegin = origDrawBegin;
        symbols.IupDrawEnd = origDrawEnd;
        symbols.IupRefresh = origRefresh;
        DrawContext.prototype.strokeRect = origStrokeRect;
    }

    // 6e. Declarative MVU chaining for onFocus/onBlur/onPointerEnter/onPointerLeave/onMap
    const mvuSurfRef = { current: null };
    let mvuFocusCount = 0;
    const mvuSurfMount = gui.mount(
        h.dialog({ title: "MVU Chained Events" }, [
            h.surface("Btn", {
                ref: mvuSurfRef,
                onFocus: () => (mvuFocusCount += 1),
            }),
        ]),
    );
    const cidFocus = mvuSurfRef.current._raw.closureIds.get("GETFOCUS_CB");
    evState.closures.get(cidFocus)({ target: mvuSurfRef.current, callback: "GETFOCUS_CB" });
    assert.strictEqual(mvuSurfRef.current.state.focused, true);
    assert.strictEqual(mvuFocusCount, 1);
    // Drop onFocus in MVU update: internal state machine must keep working
    mvuSurfMount.update(
        h.dialog({ title: "MVU Chained Events" }, [h.surface("Btn", { ref: mvuSurfRef })]),
    );
    const cidBlur = mvuSurfRef.current._raw.closureIds.get("KILLFOCUS_CB");
    evState.closures.get(cidBlur)({ target: mvuSurfRef.current, callback: "KILLFOCUS_CB" });
    assert.strictEqual(mvuSurfRef.current.state.focused, false);
    evState.closures.get(cidFocus)({ target: mvuSurfRef.current, callback: "GETFOCUS_CB" });
    assert.strictEqual(mvuSurfRef.current.state.focused, true);
    assert.strictEqual(mvuFocusCount, 1);
    mvuSurfMount.destroy();

    gui.close();

    console.log("surface.test.js: PASS");
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
