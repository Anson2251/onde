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

    console.log("surface.test.js: PASS");
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
