# Structured Data: `table` & `tree` (`@onde/gui-iup`)

Covers the 2 structured data controls shown in Tab 3 (*Table & Tree*) of
[examples/gui-gallery/tabs/data.js](../../../examples/gui-gallery/tabs/data.js).

> [← Lists, Ranges & Dates](lists.md) · [GUI Reference Home](README.md) · [Next: Colors →](colors.md)

---

## `table`

Native multi-column data grid (`IupTable` / `NSTableView` on macOS) with sortable columns, alternating
row stripes, and row/cell events.

- **Declarative:** `h.table(props?)`
- **Imperative:** `gui.table(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `headers` | `string[]` | `TITLE1..N` (`setId("TITLE", col)`) | Column header titles (**write-only** on proxy). |
| `rows` | `Array<Array<string \| number>>` | `IDVALUE` (`setId2("IDVALUE", row, col)`) + `NUMLIN`/`NUMCOL` | 2D array of cell values (**write-only** on proxy). |
| `numlin` / `numcol` | `number` | `NUMLIN` / `NUMCOL` | Explicit row / column count (set automatically when using `rows` / `headers`). |
| `visibleColumns` / `visibleLines` | `number` | `VISIBLECOLUMNS` / `VISIBLELINES` | Preferred visible columns / rows. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `SELECTIONMODE` | Row selection mode (`gui.SelectionMode.*`). |
| `showGrid` | `boolean` | `SHOWGRID` | Draw cell gridlines. |
| `sortable` | `boolean` | `SORTABLE` | Enable clickable sort headers. |
| `editable` | `boolean` | `EDITABLE` | Allow inline cell editing. |
| `alternateRows` | `boolean` | `ALTERNATEROWS` | Alternating zebra row shading. |
| `stretchLast` | `boolean` | `STRETCHLAST` | Expand last column to fill remaining width. |
| `onClick` / `onSelect` / `onRightClick` / `onChange` | `EventHandler` | `CLICK_CB` / `ENTERITEM_CB` / `RIGHTCLICK_CB` / `VALUECHANGED_CB` | Receive 1-based `ev.row` and `ev.col`. |
| `onSort` | `EventHandler` | `SORT_CB` | Receives 1-based `ev.col`. |

```js
// Declarative
h.table({
    headers: ["Widget", "Category", "IUP Class"],
    rows: model.rows,
    selectionMode: "single",
    showGrid: true,
    sortable: true,
    alternateRows: true,
    stretchLast: true,
    expand: "yes",
    onSelect: (ev) => ctx.send({ type: "selectRow", row: ev.row, col: ev.col }),
    onSort: (ev) => ctx.send({ type: "sortCol", col: ev.col }),
});

// Imperative (keep `rows` in JS state since `tbl.rows` and `tbl.headers` are write-only)
const rows = [["Ada", "Admin"], ["Lin", "Editor"]];
const tbl = gui.table({
    headers: ["Name", "Role"],
    rows,
    selectionMode: "single",
    stretchLast: true,
    expand: "yes",
});
rows.push(["Sam", "Viewer"]);
tbl.rows = rows;
// Direct 1-based cell read/write via setId2 / getId2 using IUP's "IDVALUE" attribute:
tbl.setId2("IDVALUE", 1, 2, "Owner");
console.log(tbl.getId2("IDVALUE", 1, 2)); // "Owner"
```

**Pitfalls:**
- `tbl.rows` and `tbl.headers` are **write-only** (reading `tbl.rows` returns `undefined`). Keep the array in your JS state or read individual cells with `tbl.getId2("IDVALUE", row, col)`.
- In MVU, always pass a **new array reference** for `rows` (`[...model.rows, newRow]`) rather than mutating the existing array in place—`patchProps` uses `Object.is(prevRows, nextRows)` to skip redundant native table reloads.
- `ev.row` and `ev.col` are **1-based** (`row === 1` is the first data row; `row === 0` is the header).

---

## `tree`

Hierarchical native tree view (`IupTree` / `NSOutlineView` on macOS).

- **Declarative:** `h.tree(props?)` (attach a `ref` to populate nodes after mount)
- **Imperative:** `gui.tree(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `value` | `string \| number` | `VALUE` | Currently selected node ID (e.g. `"0"`). |
| `addExpanded` | `boolean` | `ADDEXPANDED` | Newly added branches start expanded (`true` by default). |
| `showRename` | `boolean` | `SHOWRENAME` | Enable inline node renaming. |
| `showToggle` | `boolean` | `SHOWTOGGLE` | Display checkboxes beside tree nodes. |
| `onSelect` | `EventHandler` | `SELECTION_CB` | `ev.nodeId` (`number`), `ev.selected` (`boolean`). |
| `onExecuteLeaf` / `onExecuteBranch` | `EventHandler` | `EXECUTELEAF_CB` / `EXECUTEBRANCH_CB` | Double-click / Enter on leaf or branch (`ev.nodeId`). |
| `onBranchOpen` / `onBranchClose` | `EventHandler` | `BRANCHOPEN_CB` / `BRANCHCLOSE_CB` | Expand/collapse (`ev.nodeId`). |
| `onToggleValue` | `EventHandler` | `TOGGLEVALUE_CB` | Checkbox toggled (`ev.nodeId`, `ev.checked`). |
| `onRename` / `onRightClick` | `EventHandler` | `RENAME_CB` / `RIGHTCLICK_CB` | Receive `ev.nodeId`. |

### Populating a `tree` (Important IUP Ordering Rule)

IUP's `IupTree` can only receive nodes **after** its dialog is mapped (`show()` or `map()`), and
`ADDBRANCH` / `ADDLEAF` always insert at the **first child position** of the target node (shifting
subsequent IDs down). To keep branches and leaves in natural visual order, iterate in **reverse**
and read `LASTADDNODE` right after adding each branch:

```js
function populateTree(tr) {
    tr.setId("TITLE", 0, "onde"); // Node 0 is always the root
    const branches = [
        ["crates", ["ln-runtime", "ln-ffi", "ondec"]],
        ["packages", ["gui-iup"]],
        ["examples", ["gui-todo", "gui-gallery"]],
    ];
    for (let i = branches.length - 1; i >= 0; i--) {
        const [name, leaves] = branches[i];
        tr.setId("ADDBRANCH", 0, name);
        const branchId = Number(tr.get("LASTADDNODE"));
        for (let j = leaves.length - 1; j >= 0; j--) {
            tr.setId("ADDLEAF", branchId, leaves[j]);
        }
    }
}
```

```js
// Declarative (populate via ref right after gui.app() mounts & shows)
const treeRef = { current: null };

// Inside view():
h.tree({
    ref: treeRef,
    addExpanded: true,
    expand: "yes",
    onSelect(ev) {
        if (!ev.selected) return;
        const label = ev.target.getId("TITLE", ev.nodeId);
        ctx.send({ type: "status", text: `Selected #${ev.nodeId}: ${label}` });
    },
});

// Immediately after creating `app = gui.app(...)`:
populateTree(treeRef.current);

// Imperative
const tr = gui.tree({ addExpanded: true, expand: "yes" });
const dlg = gui.dialog({ title: "Files", size: "300x360", children: [tr] });
dlg.show();
populateTree(tr);
```

**Pitfalls:**
- Calling `setId("ADDBRANCH", ...)` **before** `dlg.show()` / `dlg.map()` is ignored by IUP.
- If you insert branches in forward order using hardcoded node IDs (`0`, `1`, `2`), all leaves end up inside the first branch because every `ADDBRANCH` shifts existing IDs. Always reverse-iterate a sibling list, or build depth-first and use `ADD*` for a parent's first child / `INSERT*` for later siblings. Read `LASTADDNODE` after every insertion.
- To rebuild a tree, clear children first (`tr.setId("DELNODE", 0, "CHILDREN")`), then reconstruct and re-apply the selected value. Rebuilding without clearing duplicates nodes.
- Tree nodes have IUP's default folder/document icons. Per-node custom images and drag/drop are not wrapped yet: the plugin exposes no image-handle setter or `DRAGDROP*_CB` route.
- Keep a `path -> node id` map built while inserting; callbacks only give `ev.nodeId`, not the label/path.
