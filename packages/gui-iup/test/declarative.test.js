"use strict";

const assert = require("assert");
const gui = require("..");
const { h } = gui;
const { symbols } = require("../lib/binding");

async function testMountAndReconcile() {
    // 1. Plain VNodes, shorthands, falsy filtering, function components & JSON serialization
    function Badge({ text, accent }) {
        return h.label(accent ? `[${text}]` : text, { align: "center", expand: "horizontal" });
    }

    const vnode = h.vbox({ gap: 6 }, [
        false,
        null,
        undefined,
        h(Badge, { text: "v1", accent: true }),
        [h.button("Go", { expand: "horizontal" })],
    ]);
    assert.strictEqual(vnode.children.length, 2);
    assert.strictEqual(JSON.parse(JSON.stringify(vnode.children[1])).props.expand, "horizontal");

    // 2. Mount, refs, prop diffing, and keyed child reconciliation (add, reorder, remove, replace)
    const boxRef = { current: null };
    const titleRef = { current: null };

    const makeTree = (title, rows, showExtra) =>
        h.dialog({ title, size: "260x160", resizable: false }, [
            h.vbox({ ref: boxRef, gap: 4 }, [
                h.label(title, {
                    key: "hdr",
                    ref: titleRef,
                    align: "center",
                    expand: "horizontal",
                }),
                ...rows.map((r) => h.label(r.text, { key: r.id, expand: "horizontal" })),
                showExtra && h.button("Extra", { key: "extra" }),
            ]),
        ]);

    const mounted = gui.mount(
        makeTree(
            "Start",
            [
                { id: "a", text: "Row A" },
                { id: "b", text: "Row B" },
            ],
            false,
        ),
    );

    assert.ok(mounted.root !== null);
    assert.strictEqual(mounted.root.title, "Start");
    assert.strictEqual(mounted.root.resizable, false);
    assert.strictEqual(titleRef.current.title, "Start");
    assert.strictEqual(symbols.IupGetChildCount(boxRef.current.handle), 3);

    // Update props + reorder keyed rows + add conditional button + add row C
    const originalTitleEl = titleRef.current;
    mounted.update(
        makeTree(
            "Updated",
            [
                { id: "b", text: "Row B!" },
                { id: "c", text: "Row C" },
                { id: "a", text: "Row A" },
            ],
            true,
        ),
    );

    // Same label element reused in place (not recreated)
    assert.strictEqual(titleRef.current, originalTitleEl);
    assert.strictEqual(titleRef.current.title, "Updated");
    assert.strictEqual(mounted.root.title, "Updated");
    assert.strictEqual(symbols.IupGetChildCount(boxRef.current.handle), 5);

    // Verify native IUP child order matches keyed reorder: hdr, b, c, a, extra
    const titles = [];
    for (let i = 0; i < 5; i++) {
        const ch = symbols.IupGetChild(boxRef.current.handle, i);
        titles.push(symbols.IupGetAttribute(ch, "TITLE"));
    }
    assert.deepStrictEqual(titles, ["Updated", "Row B!", "Row C", "Row A", "Extra"]);

    // Remove rows and conditional button
    mounted.update(makeTree("Shrunk", [{ id: "c", text: "Only C" }], false));
    assert.strictEqual(symbols.IupGetChildCount(boxRef.current.handle), 2);
    const shrunkSecond = symbols.IupGetChild(boxRef.current.handle, 1);
    assert.strictEqual(symbols.IupGetAttribute(shrunkSecond, "TITLE"), "Only C");

    mounted.destroy();
    assert.strictEqual(titleRef.current, null);
    gui.close();
}

async function testFactory() {
    const outputs = [];
    const changeSnapshots = [];

    const TodoRow = gui.factory({
        key: (item) => item.id,
        init: (data) => ({ id: data.id, title: data.title, done: Boolean(data.done) }),
        update(item, msg, ctx) {
            if (msg === "toggle") {
                const next = { ...item, done: !item.done };
                ctx.emit({ type: "toggled", id: item.id, done: next.done });
                return next;
            }
            if (msg === "remove") {
                ctx.emit({ type: "removed", id: item.id });
                ctx.remove();
                return item;
            }
            return item;
        },
        view(item, ctx) {
            return h.hbox({ gap: 6, expand: "horizontal" }, [
                h.label(`${item.done ? "[x]" : "[ ]"} ${item.title}`, { expand: "horizontal" }),
                h.button("x", { onClick: () => ctx.send("remove") }),
            ]);
        },
    });

    const list = TodoRow.mount({
        container: "vbox",
        gap: 4,
        expand: "horizontal",
        onOutput: (out) => outputs.push(out),
    });
    const unsub = list.onChange((items) =>
        changeSnapshots.push(items.map((x) => `${x.id}:${x.done}`)),
    );

    // Embed factory directly inside a declarative dialog tree
    const dlgMount = gui.mount(
        h.dialog({ title: "Factory Test", size: "240x160" }, [
            h.vbox({ gap: 6 }, [h.label("Todos", { align: "center" }), list]),
        ]),
    );

    list.push({ id: 1, title: "Alpha" }, { id: 2, title: "Beta" });
    assert.strictEqual(list.length, 2);
    assert.strictEqual(symbols.IupGetChildCount(list.element.handle), 2);

    list.unshift({ id: 0, title: "Zero" });
    assert.deepStrictEqual(list.keys(), [0, 1, 2]);
    assert.strictEqual(symbols.IupGetChildCount(list.element.handle), 3);

    // Targeted item update without touching siblings
    list.updateByKey(1, (prev) => ({ ...prev, title: "Alpha Edited", done: true }));
    assert.strictEqual(list.getByKey(1).done, true);
    const row1Box = symbols.IupGetChild(list.element.handle, 1);
    const row1Label = symbols.IupGetChild(row1Box, 0);
    assert.strictEqual(symbols.IupGetAttribute(row1Label, "TITLE"), "[x] Alpha Edited");

    // Move item 2 ("Beta") to index 0
    assert.strictEqual(list.move(2, 0), true);
    assert.deepStrictEqual(list.keys(), [2, 0, 1]);
    const firstBox = symbols.IupGetChild(list.element.handle, 0);
    const firstLabel = symbols.IupGetChild(firstBox, 0);
    assert.strictEqual(symbols.IupGetAttribute(firstLabel, "TITLE"), "[ ] Beta");

    // Keyed sync: drop 0, keep 1 (updated), add 3, reorder [3, 1, 2]
    list.sync([
        { id: 3, title: "Gamma", done: false },
        { id: 1, title: "Alpha Synced", done: false },
        { id: 2, title: "Beta", done: true },
    ]);
    assert.deepStrictEqual(list.keys(), [3, 1, 2]);
    assert.strictEqual(symbols.IupGetChildCount(list.element.handle), 3);
    assert.strictEqual(
        symbols.IupGetAttribute(
            symbols.IupGetChild(symbols.IupGetChild(list.element.handle, 0), 0),
            "TITLE",
        ),
        "[ ] Gamma",
    );

    // Item-scoped ctx.send via internal entry ctx (verifies isolated update + emit + remove)
    list._entries[0].ctx.send("toggle");
    assert.strictEqual(list.getByKey(3).done, true);
    assert.deepStrictEqual(outputs[0], { type: "toggled", id: 3, done: true });

    list._entries[0].ctx.send("remove");
    assert.deepStrictEqual(list.keys(), [1, 2]);
    assert.strictEqual(symbols.IupGetChildCount(list.element.handle), 2);
    assert.deepStrictEqual(outputs[1], { type: "removed", id: 3 });

    // Parent mount destroy detaches external factory cleanly without destroying it
    dlgMount.destroy();
    assert.strictEqual(list._destroyed, false);

    list.clear();
    assert.strictEqual(list.length, 0);
    unsub();
    list.destroy();
    assert.ok(changeSnapshots.length >= 5);
    gui.close();
}

async function testMvuApp() {
    const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Set: 3 });
    let renderCount = 0;
    const countRef = { current: null };

    const instance = gui.app({
        show: false,
        handleSignals: false,
        init: () => ({ count: 0 }),
        update(model, msg) {
            if (msg === Msg.Inc) return { count: model.count + 1 };
            if (msg === Msg.Dec) return { count: model.count - 1 };
            if (msg && msg.type === "set") return { count: msg.value };
            return model;
        },
        view(model) {
            renderCount += 1;
            return h.dialog({ title: `Count: ${model.count}`, size: "200x100" }, [
                h.label(String(model.count), {
                    ref: countRef,
                    align: "center",
                    expand: "horizontal",
                }),
            ]);
        },
    });

    assert.strictEqual(renderCount, 1);
    assert.strictEqual(countRef.current.title, "0");

    // Synchronous sends coalesce into a single microtask re-render.
    instance.send(Msg.Inc);
    instance.send(Msg.Inc);
    instance.send(Msg.Inc);
    instance.send(Msg.Dec);

    setTimeout(() => {
        assert.strictEqual(instance.getModel().count, 2);
        assert.strictEqual(renderCount, 2, `expected 1 batched re-render, got ${renderCount - 1}`);
        assert.strictEqual(countRef.current.title, "2");
        assert.strictEqual(instance.mount.root.title, "Count: 2");

        // Trigger one more async update, then quit with code 5.
        instance.send({ type: "set", value: 42 });
        setTimeout(() => {
            assert.strictEqual(countRef.current.title, "42");
            instance.quit(5);
        }, 30);
    }, 30);

    const code = await instance.done;
    assert.strictEqual(code, 5);
}

async function testExtendedDeclarativeWidgets() {
    const tblRef = { current: null };
    const zboxRef = { current: null };
    const expRef = { current: null };

    function render(step) {
        return h.dialog({ title: "Extended Declarative" }, [
            h.vbox({ gap: 6 }, [
                h.zbox({ ref: zboxRef, valuePos: step }, [h.label("Page 0"), h.label("Page 1")]),
                h.expander(
                    { ref: expRef, title: "Section", state: step === 0 ? "open" : "close" },
                    h.radio(h.hbox([h.toggle("One"), h.toggle("Two")])),
                ),
                h.multiBox({ gapHoriz: 4, gapVert: 4 }, [
                    h.link("https://onde.dev", "Onde"),
                    h.dial({ orientation: "circular", value: 0.25 }),
                ]),
                h.backgroundBox({ bgColor: "245 245 245" }, h.datePick({ value: "2026/12/09" })),
                h.sbox({ direction: "east" }, h.calendar({ value: "2026/12/09" })),
                h.detachBox({}, h.tree({ addExpanded: true })),
                h.cbox([h.colorBar({ numCells: 4 }), h.colorBrowser({ rgb: "10 20 30" })]),
                h.table({
                    ref: tblRef,
                    headers: ["Col A", "Col B"],
                    rows: step === 0 ? [["r1", "v1"]] : [["r1", "v1"], ["r2", "v2"]],
                    showGrid: true,
                }),
            ]),
        ]);
    }

    const m = gui.mount(render(0));
    assert.strictEqual(m.root.map(), 0);
    assert.strictEqual(zboxRef.current.valuePos, "0");
    assert.strictEqual(expRef.current.state, "open");
    assert.strictEqual(tblRef.current.numlin, "1");
    assert.strictEqual(tblRef.current.getId2("IDVALUE", 1, 2), "v1");

    m.update(render(1));
    assert.strictEqual(zboxRef.current.valuePos, "1");
    assert.strictEqual(expRef.current.state, "close");
    assert.strictEqual(tblRef.current.numlin, "2");
    assert.strictEqual(tblRef.current.getId2("IDVALUE", 2, 2), "v2");

    m.destroy();

    // Regression: detachBox reparenting into a floating window must survive MVU re-renders
    // without crashing Cocoa's tracking-area cleanup or yanking the floating box back.
    const dbRef = { current: null };
    const renderDetach = (n) =>
        h.dialog({ title: "Detach Regression" }, [
            h.frame(
                { title: "Holder" },
                h.detachBox(
                    { ref: dbRef, showGrip: true, restoreWhenClosed: true },
                    h.label(`Detached ${n}`),
                ),
            ),
        ]);
    const dm = gui.mount(renderDetach(0));
    dm.root.map();
    dbRef.current.set("DETACH", null);
    dm.update(renderDetach(1));
    dbRef.current.set("RESTORE", null);
    dm.update(renderDetach(2));
    dm.destroy();
    gui.close();
}

async function testRound1Regressions() {
    // 1. MVU dropped props reset non-inheritable box spacing and dialog minSize/maxSize/shrink
    const vboxRef = { current: null };
    const mboxRef = { current: null };
    const m = gui.mount(
        h.dialog(
            {
                title: "Drop Props",
                minSize: "500x400",
                maxSize: "900x700",
                shrink: true,
            },
            [
                h.vbox({ ref: vboxRef, margin: "12x12", gap: 10 }, [
                    h.multiBox({ ref: mboxRef, margin: "6x6", gapHoriz: 8, gapVert: 4 }, [
                        h.label("A"),
                    ]),
                ]),
            ],
        ),
    );
    assert.strictEqual(vboxRef.current.get("NMARGIN"), "12x12");
    assert.strictEqual(vboxRef.current.get("NGAP"), "10");
    assert.strictEqual(mboxRef.current.get("NMARGIN"), "6x6");
    assert.strictEqual(mboxRef.current.get("NGAPHORIZ"), "8");
    assert.strictEqual(mboxRef.current.get("NGAPVERT"), "4");
    assert.deepStrictEqual(m.root._raw.explicitMinSize, [500, 400]);
    assert.strictEqual(m.root._raw.explicitMaxSize, "900x700");
    assert.strictEqual(m.root._raw.allowShrink, true);
    assert.strictEqual(m.root.get("_ONDE_EXPLICIT_MINSIZE"), "500x400");

    // Drop all those props
    m.update(
        h.dialog({ title: "Drop Props" }, [
            h.vbox({ ref: vboxRef }, [h.multiBox({ ref: mboxRef }, [h.label("A")])]),
        ]),
    );
    assert.notStrictEqual(vboxRef.current.get("NMARGIN"), "12x12");
    assert.notStrictEqual(vboxRef.current.get("NGAP"), "10");
    assert.notStrictEqual(mboxRef.current.get("NMARGIN"), "6x6");
    assert.notStrictEqual(mboxRef.current.get("NGAPHORIZ"), "8");
    assert.notStrictEqual(mboxRef.current.get("NGAPVERT"), "4");
    assert.strictEqual(m.root._raw.explicitMinSize, null);
    assert.strictEqual(m.root._raw.explicitMaxSize, null);
    assert.strictEqual(m.root._raw.allowShrink, false);
    assert.notStrictEqual(m.root.get("_ONDE_EXPLICIT_MINSIZE"), "500x400");
    m.destroy();

    // 2. Declarative h.dialog child-count transitions: 0 -> 1 -> 3 -> 1 -> 0
    const dm = gui.mount(h.dialog({ title: "Child Transitions" }, []));
    const dlgH = dm.root.handle;
    assert.strictEqual(symbols.IupGetChildCount(dlgH), 1);
    const wrapperH = symbols.IupGetChild(dlgH, 0);
    assert.strictEqual(symbols.IupGetChildCount(wrapperH), 0);

    // 0 -> 1
    dm.update(h.dialog({ title: "Child Transitions" }, [h.label("One", { key: "1" })]));
    assert.strictEqual(symbols.IupGetChildCount(dlgH), 1);
    assert.strictEqual(symbols.IupGetChildCount(wrapperH), 1);

    // 1 -> 3
    dm.update(
        h.dialog({ title: "Child Transitions" }, [
            h.label("One", { key: "1" }),
            h.label("Two", { key: "2" }),
            h.label("Three", { key: "3" }),
        ]),
    );
    assert.strictEqual(symbols.IupGetChildCount(dlgH), 1);
    assert.strictEqual(symbols.IupGetChildCount(wrapperH), 3);

    // 3 -> 1
    dm.update(h.dialog({ title: "Child Transitions" }, [h.label("Two", { key: "2" })]));
    assert.strictEqual(symbols.IupGetChildCount(dlgH), 1);
    assert.strictEqual(symbols.IupGetChildCount(wrapperH), 1);
    assert.strictEqual(symbols.IupGetAttribute(symbols.IupGetChild(wrapperH, 0), "TITLE"), "Two");

    // 1 -> 0
    dm.update(h.dialog({ title: "Child Transitions" }, []));
    assert.strictEqual(symbols.IupGetChildCount(dlgH), 1);
    assert.strictEqual(symbols.IupGetChildCount(wrapperH), 0);
    dm.destroy();

    // 3. h("surface", props, "Text") string-child folding
    const surfVNode = h("surface", { className: "btn" }, "Folded Surface");
    assert.strictEqual(surfVNode.props.text, "Folded Surface");
    assert.strictEqual(surfVNode.children.length, 0);
    const surfMount = gui.mount(h.dialog({ title: "Surf Fold" }, [surfVNode]));
    const surfWrapper = symbols.IupGetChild(surfMount.root.handle, 0);
    const surfH = symbols.IupGetChild(surfWrapper, 0);
    const surfEl = require("../lib/events").state.byHandle.get(
        require("../lib/events").handleKey(surfH),
    );
    assert.strictEqual(surfEl.text, "Folded Surface");
    surfMount.destroy();

    // 4. Factory ctx.index() returns target index during init() and initial view()
    const seenInit = [];
    const seenView = [];
    const IndexedFactory = gui.factory({
        key: (d) => d.id,
        init(data, ctx) {
            seenInit.push({ id: data.id, index: ctx.index() });
            return { ...data, initIdx: ctx.index() };
        },
        view(state, ctx) {
            seenView.push({ id: state.id, index: ctx.index() });
            return h.label(`${state.id}@${ctx.index()}`);
        },
    });
    const inst = IndexedFactory.mount();
    inst.push({ id: "a" }, { id: "b" });
    inst.insert(1, { id: "mid" });
    inst.unshift({ id: "u0" }, { id: "u1" });
    inst.sync([
        { id: "u0" },
        { id: "syncNew" },
        { id: "a" },
    ]);

    assert.deepStrictEqual(seenInit, [
        { id: "a", index: 0 },
        { id: "b", index: 1 },
        { id: "mid", index: 1 },
        { id: "u0", index: 0 },
        { id: "u1", index: 1 },
        { id: "u0", index: 0 },
        { id: "syncNew", index: 1 },
        { id: "a", index: 2 },
    ]);
    assert.deepStrictEqual(seenView.slice(0, 5), [
        { id: "a", index: 0 },
        { id: "b", index: 1 },
        { id: "mid", index: 1 },
        { id: "u0", index: 0 },
        { id: "u1", index: 1 },
    ]);
    // Verify syncNew initial view saw index 1 (never -1)
    assert.ok(
        seenView.every((entry) => entry.index >= 0),
        `expected all ctx.index() >= 0, got ${JSON.stringify(seenView)}`,
    );
    inst.destroy();
    gui.close();
}

async function main() {
    await testMountAndReconcile();
    await testFactory();
    await testExtendedDeclarativeWidgets();
    await testRound1Regressions();
    await testMvuApp();
    console.log("declarative.test.js: PASS");
}

main().catch((err) => {
    console.error(err);
    gui.close();
    process.exit(1);
});
