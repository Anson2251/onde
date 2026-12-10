# Colors: `colorBar`, `colorBrowser` & `backgroundBox` (`@onde/gui-iup`)

Covers the 3 color & swatch widgets shown in Tab 4 (*Colors*) of
[examples/gui-gallery/tabs/colors.js](../../../examples/gui-gallery/tabs/colors.js).

> [← Table & Tree](data.md) · [GUI Reference Home](README.md) · [Next: Layouts & Containers →](layouts.md)

---

## `colorBar`

Multi-cell color palette swatch bar (`IupColorbar`).

- **Declarative:** `h.colorBar(props?)`
- **Imperative:** `gui.colorBar(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Palette layout direction. |
| `numCells` | `number` | `NUM_CELLS` | Number of color cells (default 16). |
| `numParts` | `number` | `NUM_PARTS` | Rows (when horizontal) or columns (when vertical). |
| `squared` | `boolean` | `SQUARED` | Force square swatch cells. |
| `showSecondary` | `boolean` | `SHOW_SECONDARY` | Enable right-click secondary color cell. |
| `onSelect` / `onSwitch` | `EventHandler` | `SELECT_CB` / `SWITCH_CB` | Receive `ev.cell` (`number`) and `ev.type`. Read RGB via `ev.target.getId("CELL", ev.cell)`. |
| `onExtended` | `EventHandler` | `EXTENDED_CB` | Double-click on a cell (`ev.cell`). |

```js
// Declarative
h.colorBar({
    orientation: "horizontal",
    numCells: 16,
    numParts: 2,
    squared: true,
    size: "260x64",
    expand: "horizontal",
    onSelect(ev) {
        const rgb = ev.target.getId("CELL", ev.cell);
        if (rgb) ctx.send({ type: "color", rgb });
    },
});

// Imperative
const palette = gui.colorBar({
    orientation: "horizontal",
    numCells: 8,
    size: "240x36",
    onSelect: (ev) => console.log("Picked:", ev.target.getId("CELL", ev.cell)),
});
palette.setId("CELL", 0, "37 99 235"); // customize cell 0 color
```

---

## `colorBrowser`

Interactive HSI color wheel + saturation/intensity triangle picker (`IupColorBrowser`).

- **Declarative:** `h.colorBrowser(props?)`
- **Imperative:** `gui.colorBrowser(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `rgb` | `string` | `RGB` | Color as `"R G B"` (`"37 99 235"`). |
| `hsi` | `string` | `HSI` | Color as `"H S I"`. |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires while dragging; read `ev.target.rgb`. |

```js
// Declarative
h.colorBrowser({
    rgb: model.rgb,
    size: "240x240",
    onChange: (ev) => ctx.send({ type: "color", rgb: ev.target.rgb }),
});

// Imperative
const picker = gui.colorBrowser({
    rgb: "37 99 235",
    size: "240x240",
    onChange: (ev) => console.log("RGB:", ev.target.rgb),
});
picker.rgb = "16 185 129";
```

**Pitfalls:**
- Give `colorBrowser` an explicit square `size` (such as `"240x240"`) and give any adjacent `"RGB: ..."` label a fixed width (`size: "200x"`) so the picker wheel doesn't resize during live drags as text length changes.
- `@onde/gui-iup` automatically skips redundant `RGB` writes when the new value matches the widget's current `RGB` (preventing feedback loops on drag).

---

## `backgroundBox`

Single-child native container with a custom solid background color and optional 1px border.

- **Declarative:** `h.backgroundBox(props?, child)` or `h.backgroundBox(child, props?)`
- **Imperative:** `gui.backgroundBox(child?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `bgColor` / `backColor` | `string` | `BGCOLOR` / `BACKCOLOR` | Solid fill color `"R G B"`. |
| `border` | `boolean` | `BORDER` | Draw 1px frame border. |

```js
// Declarative
h.backgroundBox(
    { bgColor: "219 234 254", border: true, expand: "horizontal" },
    h.label("Info Banner", { fgColor: "30 58 138", align: "center", expand: "horizontal" }),
);

// Imperative
const swatch = gui.backgroundBox(gui.space({ size: "1x1" }), {
    bgColor: "37 99 235",
    border: true,
    size: "120x60",
});
swatch.bgColor = "16 185 129";
```

**Pitfalls:**
- On macOS Dark Mode, native `label` text defaults to white. Whenever you place a `label` inside a light pastel `backgroundBox`, explicitly set a dark `fgColor` (e.g., `fgColor: "30 58 138"`) so it stays legible in both Light and Dark Mode—or use [`surface`](surface.md#surface) with `var(--sys-*)` theme variables.
