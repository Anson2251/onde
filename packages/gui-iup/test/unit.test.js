"use strict";

const assert = require("assert");
const gui = require("..");

async function main() {
    // 1. Version & open idempotence
    gui.open();
    gui.open();
    assert.strictEqual(typeof gui.version(), "string");
    assert.ok(gui.version().startsWith("4."), `expected IUP 4.x, got ${gui.version()}`);

    // 2. IupStoreAttribute safety: ASCII, multi-byte UTF-8, long (>4 KB) strings, null reset
    const lbl = gui.label("initial");
    assert.strictEqual(lbl.title, "initial");

    const utf8 = "Hello 日本語 🚀 café — naïve";
    lbl.title = utf8;
    assert.strictEqual(lbl.title, utf8);

    const longText = "x".repeat(5000) + "-end";
    lbl.title = longText;
    assert.strictEqual(lbl.title, longText);

    lbl.set("TIP", "hover text");
    assert.strictEqual(lbl.get("TIP"), "hover text");
    lbl.set("TIP", null);
    assert.strictEqual(lbl.get("TIP"), undefined);

    // 3. Validated string-literal enums, strict Proxy property whitelist & decoding
    lbl.align = "center";
    assert.strictEqual(lbl.align, "center");
    assert.strictEqual(lbl.align, gui.Align.Center);
    assert.strictEqual(lbl.get("ALIGNMENT"), "center");

    lbl.expand = "horizontal";
    assert.strictEqual(lbl.expand, "horizontal");
    assert.strictEqual(lbl.expand, gui.Expand.Horizontal);

    assert.throws(() => {
        lbl.align = "ACENTER";
    }, TypeError);
    assert.throws(() => {
        lbl.expand = "horizontl";
    }, TypeError);
    assert.throws(() => {
        lbl.expand = gui.Align.Center;
    }, TypeError);
    assert.throws(() => {
        lbl.expnd = "horizontal";
    }, TypeError);
    assert.throws(() => lbl.set("ALIGNMENT", "ACENTER"), TypeError);
    assert.throws(() => lbl.set("EXPAND", "YES"), TypeError);

    assert.throws(() => gui.fileDialog({ type: gui.MessageType.Error }), TypeError);
    assert.throws(() => gui.messageDialog({ type: gui.DialogType.Open }), TypeError);

    // 4. Canonical callback rejection for unknown events
    const testBtn = gui.button("Click");
    assert.throws(() => testBtn.on("nonexistent", () => {}), TypeError);
    assert.throws(() => testBtn.on("click", 123), TypeError);

    // 5. All Tier-1 widget constructors & attributes
    const txt = gui.text({ value: "hello", placeholder: "enter", readonly: false });
    assert.strictEqual(txt.value, "hello");

    const chk = gui.toggle("Check me", { checked: true });
    assert.strictEqual(chk.checked, true);
    chk.checked = false;
    assert.strictEqual(chk.checked, false);

    const lst = gui.list({ items: ["Alpha", "Beta", "Gamma"], dropdown: true });
    assert.strictEqual(lst.get("1"), "Alpha");
    assert.strictEqual(lst.get("2"), "Beta");
    assert.strictEqual(lst.get("3"), "Gamma");

    const prg = gui.progress({ min: 0, max: 100, value: 25 });
    assert.strictEqual(prg.get("MAX"), "100");

    const sld = gui.slider({ orientation: gui.Orientation.Horizontal, min: 0, max: 10, value: 5 });
    assert.strictEqual(sld.get("MAX"), "10");

    const sep = gui.separator();
    const fl = gui.fill();
    const sp = gui.space({ size: "12x12" });
    const frm = gui.frame(gui.vbox([lbl, testBtn, txt, chk], { gap: 4 }), { title: "Box" });
    const grd = gui.grid([lst, prg, sld, sep], { columns: 2, gapcol: 4, gaplin: 4 });
    const tb = gui.tabs([frm, grd]);
    const spl = gui.split(gui.scroll(tb), gui.hbox([fl, sp], { gap: 2 }));
    const mnu = gui.menu([
        gui.submenu("File", gui.menu([gui.item("New"), gui.menuSeparator(), gui.item("Exit")])),
    ]);

    const fdlg = gui.fileDialog({ type: gui.DialogType.Save, title: "Save As" });
    assert.strictEqual(fdlg.get("DIALOGTYPE"), gui.DialogType.Save);
    assert.strictEqual(fdlg.title, "Save As");
    fdlg.destroy();

    const mdlg = gui.messageDialog({
        type: gui.MessageType.Warning,
        buttons: gui.MessageButtons.YesNo,
        title: "Confirm",
        message: "Proceed?",
    });
    assert.strictEqual(mdlg.get("DIALOGTYPE"), gui.MessageType.Warning);
    assert.strictEqual(mdlg.get("BUTTONS"), gui.MessageButtons.YesNo);
    assert.strictEqual(mdlg.value, "Proceed?");
    mdlg.destroy();

    const dlg = gui.dialog({
        title: "Unit Test",
        size: "200x120",
        resizable: false,
        children: spl,
        menu: mnu,
    });
    assert.strictEqual(dlg.title, "Unit Test");
    assert.strictEqual(dlg.get("RESIZE"), gui.Resize.No);

    // 5b. Auto-enforced minimum window size prevents clipping widgets on resize
    const resizeDlg = gui.dialog({
        title: "MinSize Guard",
        size: "300x200",
        children: [
            gui.vbox(
                [
                    gui.label("Minimum width content", { expand: "horizontal" }),
                    gui.button("Action"),
                ],
                {
                    gap: 6,
                    margin: "12x12",
                },
            ),
        ],
    });
    resizeDlg.show();
    const appliedMin = resizeDlg.minSize;
    assert.ok(
        typeof appliedMin === "string" && /^\d+x\d+$/.test(appliedMin),
        `expected WxH minSize, got ${appliedMin}`,
    );
    const [minW, minH] = appliedMin.split("x").map(Number);
    assert.ok(minW > 50 && minH > 40, `expected non-trivial auto minSize, got ${appliedMin}`);
    resizeDlg.minSize = "600x450";
    assert.strictEqual(resizeDlg.minSize, "600x450");
    // Refresh must re-apply NSWindow minSize (IUP Cocoa LayoutUpdate resets it to 1x1).
    resizeDlg.refresh();
    if (process.platform === "darwin") {
        const ffi = require("onde:ffi");
        const { libPath } = require("../lib/binding");
        const NSSize = ffi.Struct.define([
            ["w", ffi.f64],
            ["h", ffi.f64],
        ]);
        const raw = ffi.dlopen(libPath, {
            IupGetAttribute: { args: [ffi.Ptr, ffi.cstring], ret: ffi.Ptr },
        });
        const objc = ffi.dlopen("/usr/lib/libobjc.A.dylib", {
            sel_registerName: { args: [ffi.cstring], ret: ffi.Ptr },
            objc_msgSend: { args: [ffi.Ptr, ffi.Ptr], ret: NSSize },
        });
        const nsWin = raw.symbols.IupGetAttribute(resizeDlg.handle, "WID");
        const actualMin = objc.symbols.objc_msgSend(
            nsWin,
            objc.symbols.sel_registerName("minSize"),
        );
        assert.ok(
            actualMin.w >= 600 && actualMin.h >= 450,
            `expected NSWindow.minSize >= 600x450 after refresh, got ${actualMin.w}x${actualMin.h}`,
        );
    }
    assert.strictEqual(resizeDlg.get("USERSIZE"), undefined);
    resizeDlg.destroy();

    // 6. Unified single dispatcher: Msg enum + inline closures + off() + quit() from handler
    const Msg = gui.enum("Msg", { TickMsg: 1 });
    let msgTicks = 0;
    let closureTicks = 0;
    let stoppedTicks = 0;

    gui.dispatch((msg, ev) => {
        if (msg === Msg.TickMsg) {
            msgTicks += 1;
            assert.strictEqual(ev.callback, "ACTION_CB");
            assert.ok(ev.target !== null);
            checkDone();
        }
    });

    const tMsg = gui.timer(20, Msg.TickMsg);
    const tClosure = gui.timer(20, (ev) => {
        closureTicks += 1;
        assert.strictEqual(ev.callback, "ACTION_CB");
        assert.strictEqual(ev.target, tClosure);
        checkDone();
    });
    const tOff = gui.timer(20, () => {
        stoppedTicks += 1;
    });
    tOff.off("tick");

    function checkDone() {
        if (msgTicks >= 2 && closureTicks >= 2) {
            tMsg.set("RUN", false);
            tClosure.set("RUN", false);
            tOff.set("RUN", false);
            tMsg.destroy();
            tClosure.destroy();
            tOff.destroy();
            gui.quit(7);
        }
    }

    // Safety timeout in case timers never fire.
    const guard = setTimeout(() => {
        gui.quit(99);
    }, 3000);

    const code = await gui.run({ handleSignals: false });
    clearTimeout(guard);

    assert.strictEqual(code, 7, `expected exit code 7 from handler quit(), got ${code}`);
    assert.ok(msgTicks >= 2, `expected >= 2 Msg ticks, got ${msgTicks}`);
    assert.ok(closureTicks >= 2, `expected >= 2 closure ticks, got ${closureTicks}`);
    assert.strictEqual(stoppedTicks, 0, `off() timer should not fire, got ${stoppedTicks}`);

    console.log("unit.test.js: PASS");
}

main().catch((err) => {
    console.error(err);
    gui.close();
    process.exit(1);
});
