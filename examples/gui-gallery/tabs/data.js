"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Table & Tree";

const TREE_BRANCHES = [
    ["crates", ["ln-runtime", "ln-ffi", "ondec"]],
    ["packages", ["gui-iup"]],
    ["examples", ["gui-todo", "gui-gallery"]],
];

function initialState() {
    return {
        tableRows: [
            ["dialog", "Container", "IupDialog"],
            ["table", "Control", "IupTable"],
            ["tree", "Control", "IupTree"],
            ["popover", "Container", "IupPopover"],
            ["colorBrowser", "Control", "IupColorBrowser"],
        ],
        nextRowNum: 6,
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "addRow": {
            const n = model.nextRowNum;
            const nextRows = [
                ...model.tableRows,
                [`custom_${n}`, "Dynamic", `Row #${n}`],
            ];
            return {
                ...model,
                tableRows: nextRows,
                nextRowNum: n + 1,
                status: `Added table row #${nextRows.length}`,
            };
        }
        default:
            return null;
    }
}

function populateTree(treeEl) {
    if (!treeEl) return;
    treeEl.setId("TITLE", 0, "onde");
    // IUP ADDBRANCH/ADDLEAF inserts as the first child of the target node and shifts
    // subsequent IDs, so inserting in reverse order with LASTADDNODE preserves natural order.
    for (let i = TREE_BRANCHES.length - 1; i >= 0; i--) {
        const [name, leaves] = TREE_BRANCHES[i];
        treeEl.setId("ADDBRANCH", 0, name);
        const branchId = Number(treeEl.get("LASTADDNODE"));
        for (let j = leaves.length - 1; j >= 0; j--) {
            treeEl.setId("ADDLEAF", branchId, leaves[j]);
        }
    }
}

function view(model, ctx, { treeRef }) {
    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.split(
            { orientation: "vertical", value: 620, expand: "yes" },
            h.frame(
                { title: "Native Table (IupTable)", margin: "8x8", expand: "yes" },
                h.vbox({ gap: 8, expand: "yes" }, [
                    h.table({
                        headers: ["Widget", "Category", "IUP Class"],
                        rows: model.tableRows,
                        selectionMode: "single",
                        showGrid: true,
                        sortable: true,
                        alternateRows: true,
                        stretchLast: true,
                        expand: "yes",
                        onClick: (ev) =>
                            ctx.send({
                                type: "status",
                                text: `Table clicked cell (${ev.row}, ${ev.col})`,
                            }),
                        onSelect: (ev) =>
                            ctx.send({
                                type: "status",
                                text: `Table selected row ${ev.row}, col ${ev.col}`,
                            }),
                        onSort: (ev) =>
                            ctx.send({
                                type: "status",
                                text: `Table header sort clicked: column ${ev.col}`,
                            }),
                    }),
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.button("+ Add Row", {
                            size: "96x28",
                            onClick: () => ctx.send({ type: "addRow" }),
                        }),
                        h.fill(),
                        h.label(`${model.tableRows.length} rows`),
                    ]),
                ]),
            ),
            h.frame(
                { title: "Native Tree (IupTree)", margin: "8x8", expand: "yes" },
                h.tree({
                    ref: treeRef,
                    addExpanded: true,
                    expand: "yes",
                    onSelect: (ev) => {
                        if (!ev.selected) return;
                        const nodeTitle = ev.target ? ev.target.getId("TITLE", ev.nodeId) : "";
                        ctx.send({
                            type: "status",
                            text: `Tree selected #${ev.nodeId}: ${nodeTitle}`,
                        });
                    },
                    onExecuteLeaf: (ev) => {
                        const nodeTitle = ev.target ? ev.target.getId("TITLE", ev.nodeId) : "";
                        ctx.send({
                            type: "status",
                            text: `Tree opened leaf #${ev.nodeId}: ${nodeTitle}`,
                        });
                    },
                }),
            ),
        ),
    ]);
}

module.exports = { title, initialState, update, populateTree, view };
