"use strict";

const assert = require("assert");
const gui = require("..");

async function main() {
    // 1. Version & open idempotence
    gui.open();
    gui.open();
    assert.strictEqual(typeof gui.version(), "string");
    assert.ok(gui.version().startsWith("4."), `expected IUP 4.x, got ${gui.version()}`);
    const pixelRatio = gui.devicePixelRatio();
    assert.ok(typeof pixelRatio === "number" && pixelRatio >= 1, "expected a valid backing scale");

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

    // 2b. Programmatic focus is exposed as Element.focus() and gui.focus().
    assert.strictEqual(lbl.focus(), lbl);
    assert.strictEqual(gui.focus(lbl), lbl);

    // 2b-2. Creation-only text attributes are first-class props.
    const rich = gui.text({
        multiline: true,
        readonly: true,
        formatting: true,
        wordWrap: true,
        padding: "4x2",
    });
    assert.strictEqual(rich.get("FORMATTING"), "YES");
    assert.strictEqual(rich.get("WORDWRAP"), "YES");
    assert.strictEqual(rich.get("PADDING"), "4x2");

    // 2c. Native tab close button and callback registration.
    let tabClosed = -1;
    const tabEl = gui.tabs([gui.label("one"), gui.label("two")], {
        showClose: true,
        showCloseOnHover: true,
        onTabClose: (ev) => {
            tabClosed = ev.pos;
        },
    });
    assert.strictEqual(tabEl.get("SHOWCLOSE"), "YES");
    assert.strictEqual(tabEl.get("SHOWCLOSEONHOVER"), "YES");
    assert.strictEqual(tabClosed, -1);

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

    const fdlg = gui.fileDialog({ type: gui.DialogType.Save, title: "Save As", multiple: true });
    assert.strictEqual(fdlg.get("DIALOGTYPE"), gui.DialogType.Save);
    assert.strictEqual(fdlg.title, "Save As");
    assert.strictEqual(fdlg.multiple, true);
    assert.strictEqual(fdlg.get("MULTIPLEFILES"), "YES");
    fdlg.multiple = false;
    assert.strictEqual(fdlg.multiple, false);
    assert.strictEqual(fdlg.get("MULTIPLEFILES"), "NO");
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

    // Auto min size must also grow a dialog immediately on show() if its initial size is smaller
    // than its content's computed MINSIZE (rather than staying clipped until first user resize).
    const smallDlg = gui.dialog({
        title: "Too Small Initial",
        size: "120x80",
        minSize: "340x240",
        children: [gui.vbox([gui.label("Needs room")], { margin: "12x12" })],
    });
    smallDlg.show();
    const [srw, srh] = smallDlg.get("RASTERSIZE").split("x").map(Number);
    const [smw, smh] = smallDlg.get("MINSIZE").split("x").map(Number);
    assert.ok(srw >= smw && srh >= smh, `expected ${srw}x${srh} >= ${smw}x${smh} immediately`);
    assert.strictEqual(smallDlg.get("USERSIZE"), undefined);
    smallDlg.destroy();

    // 5b. Extended IUP widgets (23 newly wrapped containers, controls, dialogs, and utilities)
    const z1 = gui.label("Card 1");
    const z2 = gui.label("Card 2");
    const zb = gui.zbox([z1, z2], { valuePos: 1 });
    assert.strictEqual(zb.kind, "zbox");
    assert.strictEqual(zb.valuePos, "1");

    const rad = gui.radio(gui.vbox([gui.toggle("A"), gui.toggle("B")]));
    assert.strictEqual(rad.kind, "radio");

    const exp = gui.expander(gui.label("Details"), {
        title: "More",
        state: "close",
        barPosition: "top",
        onOpenClose: () => {},
    });
    assert.strictEqual(exp.state, "close");
    assert.strictEqual(exp.barPosition, "top");
    assert.throws(() => {
        exp.state = "invalid";
    }, TypeError);

    const mb = gui.multiBox([gui.button("1"), gui.button("2")], {
        orientation: "horizontal",
        gapHoriz: 8,
        gapVert: 4,
        margin: "6x6",
    });
    assert.strictEqual(mb.kind, "multiBox");
    assert.strictEqual(mb.gapHoriz, "8");

    const cb = gui.cbox([gui.label("Pinned", { cx: 10, cy: 20 })]);
    assert.strictEqual(cb.kind, "cbox");

    const sb = gui.sbox(gui.label("Pane"), { direction: "east", barSize: 6, showGrip: true });
    assert.strictEqual(sb.direction, "east");
    assert.strictEqual(sb.showGrip, true);

    const bg = gui.backgroundBox(gui.label("Tinted"), { bgColor: "240 240 245", border: true });
    assert.strictEqual(bg.kind, "backgroundBox");

    const db = gui.detachBox(gui.label("Dockable"), {
        orientation: "vertical",
        onDetached: () => {},
        onRestored: () => {},
    });
    assert.strictEqual(db.kind, "detachBox");

    const popAnchor = gui.button("Anchor");
    const pop = gui.popover(gui.label("Tip content"), {
        anchor: popAnchor,
        placement: "bottom",
        arrow: true,
        autoHide: true,
        onShow: () => {},
    });
    assert.strictEqual(pop.placement, "bottom");

    const lnk = gui.link("https://example.com", "Example", { onClick: () => {} });
    assert.strictEqual(lnk.url, "https://example.com");
    assert.strictEqual(lnk.title, "Example");

    const dp = gui.datePick({ value: "2026/12/09", onChange: () => {} });
    assert.strictEqual(dp.kind, "datePick");

    const cal = gui.calendar({ value: "2026/12/09", onChange: () => {} });
    assert.strictEqual(cal.kind, "calendar");

    const tr = gui.tree({
        addExpanded: true,
        showRename: true,
        onSelect: () => {},
        onBranchOpen: () => {},
        onExecuteLeaf: () => {},
    });
    assert.strictEqual(tr.kind, "tree");
    assert.strictEqual(tr.addExpanded, true);

    const tbl = gui.table({
        headers: ["Name", "Score"],
        rows: [
            ["Alice", 100],
            ["Bob", 95],
        ],
        selectionMode: "single",
        showGrid: true,
        sortable: true,
        alternateRows: true,
        onClick: () => {},
        onSelect: () => {},
        onSort: () => {},
        onChange: () => {},
    });
    assert.strictEqual(tbl.numcol, "2");
    assert.strictEqual(tbl.numlin, "2");
    assert.strictEqual(tbl.getId("TITLE", 1), "Name");
    assert.strictEqual(tbl.getId2("IDVALUE", 2, 1), "Bob");
    assert.strictEqual(tbl.getId2("IDVALUE", 1, 2), "100");
    assert.strictEqual(tbl.selectionMode, "single");

    const dl = gui.dial({ orientation: "circular", value: 0.5, density: 0.2, onChange: () => {} });
    assert.strictEqual(dl.orientation, "circular");

    const cbar = gui.colorBar({
        orientation: "horizontal",
        numCells: 8,
        numParts: 2,
        squared: true,
        onSelect: () => {},
    });
    assert.strictEqual(cbar.numCells, "8");

    const cbr = gui.colorBrowser({ rgb: "37 99 235", onChange: () => {} });
    assert.strictEqual(cbr.rgb, "37 99 235");

    const extDlg = gui.dialog({
        title: "Extended Widgets",
        children: [
            zb,
            rad,
            exp,
            mb,
            cb,
            sb,
            bg,
            db,
            popAnchor,
            lnk,
            dp,
            cal,
            tr,
            tbl,
            dl,
            cbar,
            cbr,
        ],
    });
    assert.strictEqual(extDlg.map(), 0);
    tr.setId("TITLE", 0, "Root");
    tr.setId("ADDLEAF", 0, "Leaf 1");
    assert.strictEqual(tr.getId("TITLE", 0), "Root");
    pop.destroy();
    extDlg.destroy();

    const cdlg = gui.colorDialog({ title: "Pick Color", value: "255 0 128", showAlpha: true });
    assert.strictEqual(cdlg.title, "Pick Color");
    cdlg.destroy();

    const fontDlg = gui.fontDialog({ title: "Pick Font", value: "Helvetica, 14" });
    assert.strictEqual(fontDlg.title, "Pick Font");
    fontDlg.destroy();

    const pdlg = gui.progressDialog({
        title: "Working",
        description: "Step 1",
        totalCount: 10,
        count: 3,
        onCancel: () => {},
    });
    assert.strictEqual(pdlg.totalCount, "10");
    assert.strictEqual(pdlg.count, "3");
    pdlg.destroy();

    const clip = gui.clipboard();
    assert.strictEqual(clip.kind, "clipboard");
    clip.destroy();

    // The plugin keeps one native clipboard element alive for browser-style
    // writeText/readText access. These helpers remain synchronous.
    const savedClipboard = gui.clipboard.readText();
    try {
        gui.clipboard.writeText("Standby clipboard ✓");
        assert.strictEqual(gui.clipboard.readText(), "Standby clipboard ✓");
        gui.clipboard.writeText("Replacement text");
        assert.strictEqual(gui.clipboard.readText(), "Replacement text");
        assert.throws(() => gui.clipboard.writeText(123), /expects a string/);
    } finally {
        gui.clipboard.writeText(savedClipboard);
    }

    // Symbol.dispose / `using` automatically destroys GuiElement instances on scope exit
    let scopedClip;
    {
        using c = gui.clipboard();
        scopedClip = c;
        assert.strictEqual(c.destroyed, false);
    }
    assert.strictEqual(scopedClip.destroyed, true);

    let scopedDlg;
    {
        using d = gui.fileDialog({ type: "open", title: "Scoped" });
        scopedDlg = d;
        assert.strictEqual(d.destroyed, false);
    }
    assert.strictEqual(scopedDlg.destroyed, true);

    const trIcon = gui.tray({ title: "Onde", tip: "Onde Tray", onClick: () => {} });
    assert.strictEqual(trIcon.tip, "Onde Tray");
    trIcon.destroy();

    const notif = gui.notify({
        title: "Build Done",
        body: "All tests passed",
        silent: true,
        onAction: () => {},
        onDismiss: () => {},
    });
    assert.strictEqual(notif.title, "Build Done");
    assert.strictEqual(notif.body, "All tests passed");
    notif.destroy();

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

    // 7. state.dispatchHandler must be cleared across close()/open() sessions
    const eventsState = require("../lib/events").state;
    assert.strictEqual(
        eventsState.dispatchHandler,
        null,
        "teardown should clear stale state.dispatchHandler",
    );
    gui.open();
    gui.dispatch(() => {});
    assert.notStrictEqual(eventsState.dispatchHandler, null);
    gui.close();
    assert.strictEqual(eventsState.dispatchHandler, null);

    console.log("unit.test.js: PASS");
}

main().catch((err) => {
    console.error(err);
    gui.close();
    process.exit(1);
});
