# Lists, Ranges & Dates (`@onde/gui-iup`)

Covers the 6 selection, range, and date controls shown in Tab 2 (*Lists & Ranges*) of
[examples/gui-gallery/tabs/lists.js](../../../examples/gui-gallery/tabs/lists.js).

> [← Basics & Inputs](basics.md) · [GUI Reference Home](README.md) · [Next: Table & Tree →](data.md)

---

## `list`

Scrollable listbox or dropdown combobox.

- **Declarative:** `h.list(props?)`
- **Imperative:** `gui.list(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `items` | `string[]` | 1-based item entries | Array of display strings (**write-only** on the element proxy; reading `list.items` returns `undefined`). |
| `value` | `string` | `VALUE` | Single-select: **1-based index string** (`"1"`, `"2"`, …) or `""`. With `multiple: true`: a `"+"`/`"-"` selection mask string (e.g. `"+-+-"`) with one character per item. |
| `dropdown` | `boolean` | `DROPDOWN` | Render as a popup dropdown menu instead of a scrollable list box. |
| `multiple` | `boolean` | `MULTIPLE` | Allow multi-row selection (non-dropdown only). |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires when selection changes; read `ev.target.value` (`"1"`, `"2"`, …). |
| `onSelect` | `EventHandler` | `ACTION` | Fires with `ev.index` (1-based `number`) and `ev.selected` (`boolean`). |
| `onDblClick` | `EventHandler` | `DBLCLICK_CB` | Fires on double-click with `ev.index` (1-based `number`). |

```js
// Declarative (value is a 1-based index string, e.g. "1")
h.list({
    dropdown: true,
    items: ["System", "Light", "Dark"],
    value: model.themeIndex, // e.g. "1"
    expand: "horizontal",
    onChange: (ev) => ctx.send({ type: "theme", value: ev.target.value }),
});

h.list({
    items: ["macOS arm64", "Linux x64", "Windows x64"],
    value: model.targetIndex, // e.g. "1"
    size: "x110",
    expand: "yes",
    onChange: (ev) => ctx.send({ type: "target", value: ev.target.value }),
    onDblClick: (ev) => ctx.send({ type: "openTarget", index: ev.index }),
});

// Imperative
const dd = gui.list({
    dropdown: true,
    items: ["System", "Light", "Dark"],
    value: "1",
    onChange: (ev) => console.log("Selected 1-based index:", ev.target.value),
});
dd.items = ["System", "Light", "Dark", "High Contrast"];
dd.value = "2";
```

**Pitfalls:**
- For single-select lists and dropdowns, `list.value` is a **1-based string** (`"1"` = first item, `"2"` = second item), **not** a 0-based number; store strings like `"1"` in your model. When `multiple: true`, `list.value` is instead a `"+"`/`"-"` mask string.
- `list.items` is write-only—keep your items array in JS state if you need to read or append to it.

---

## `progress`

Determinate or indeterminate (marquee) native progress bar.

- **Declarative:** `h.progress(props?)`
- **Imperative:** `gui.progress(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `min` / `max` | `number` | `MIN` / `MAX` | Value bounds (defaults `0`..`1`). |
| `value` | `number` | `VALUE` | Current progress value. |
| `marquee` | `boolean` | `MARQUEE` | Animated indeterminate mode (can be toggled live at runtime). |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Bar direction (`gui.Orientation.*`). |

```js
// Declarative
h.progress({
    min: 0,
    max: 100,
    value: model.percent,
    marquee: model.indeterminate,
    expand: "horizontal",
});

// Imperative
const bar = gui.progress({ min: 0, max: 100, value: 25, expand: "horizontal" });
bar.value = 80;
bar.marquee = true;  // switches to indeterminate animation
bar.marquee = false; // restores determinate value (80)
```

---

## `slider`

Horizontal or vertical range slider (`IupVal`).

- **Declarative:** `h.slider(props?)`
- **Imperative:** `gui.slider(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `min` / `max` | `number` | `MIN` / `MAX` | Slider bounds (defaults `0`..`1`). |
| `value` | `number` | `VALUE` | Current position. |
| `step` | `number` | `STEP` | Keyboard step increment (0..1 fraction of range). |
| `orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` | Defaults to `"horizontal"`. |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires continuously while dragging; parse with `Number(ev.target.value)`. |

```js
// Declarative
h.slider({
    min: 0,
    max: 100,
    value: model.volume,
    expand: "horizontal",
    onChange: (ev) => ctx.send({ type: "volume", value: Number(ev.target.value) }),
});

// Imperative
const vert = gui.slider({
    orientation: "vertical",
    min: 0,
    max: 100,
    value: 60,
    size: "x80",
    onChange: (ev) => console.log("value:", Number(ev.target.value)),
});
```

**Pitfalls:**
- `ev.target.value` is read from IUP as a string (`"45.0"`); wrap with `Number(ev.target.value)` before doing arithmetic.

---

## `dial`

Rotary circular or linear precision dial knob (`IupDial`).

- **Declarative:** `h.dial(props?)`
- **Imperative:** `gui.dial(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical" \| "circular"` | `ORIENTATION` | Knob style (`gui.DialOrientation.*`). |
| `density` | `number` | `DENSITY` | Visual tick density (e.g. `0.2`). |
| `flat` | `boolean` | `FLAT` | Flat visual style without raised border. |
| `value` | `number` | `VALUE` | Accumulated angle/delta value. |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires while rotating; read `Number(ev.target.value)`. |

```js
// Declarative
h.dial({
    orientation: "circular",
    size: "72x72",
    density: 0.2,
    onChange: (ev) => ctx.send({ type: "dial", value: Number(ev.target.value) }),
});

// Imperative
const knob = gui.dial({
    orientation: "circular",
    size: "72x72",
    onChange: (ev) => console.log("angle:", Number(ev.target.value)),
});
```

---

## `datePick`

Compact native date picker input field.

- **Declarative:** `h.datePick(props?)`
- **Imperative:** `gui.datePick(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `value` | `string` | `VALUE` | Date formatted as `"YYYY/MM/DD"` (e.g. `"2026/12/09"`). |
| `minDate` / `maxDate` | `string` | `MINDATE` / `MAXDATE` | Optional allowed date range (`"YYYY/MM/DD"`). |
| `order` | `string` | `ORDER` | Component order (`"DMY"`, `"MDY"`, `"YMD"`). |
| `separator` | `string` | `SEPARATOR` | Date delimiter character (default `"/"`). |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires when date changes; read `ev.target.value`. |

```js
// Declarative
h.datePick({
    value: model.dueDate,
    onChange: (ev) => ctx.send({ type: "date", value: ev.target.value }),
});

// Imperative
const dp = gui.datePick({
    value: "2026/12/09",
    onChange: (ev) => console.log("Date:", ev.target.value),
});
```

---

## `calendar`

Embedded monthly calendar picker.

- **Declarative:** `h.calendar(props?)`
- **Imperative:** `gui.calendar(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `value` | `string` | `VALUE` | Selected date `"YYYY/MM/DD"`. |
| `minDate` / `maxDate` | `string` | `MINDATE` / `MAXDATE` | Optional allowed date range (`"YYYY/MM/DD"`). |
| `weekNumbers` | `boolean` | `WEEKNUMBERS` | Show ISO week numbers column. |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires when day changes; read `ev.target.value`. |

```js
// Declarative
h.calendar({
    value: model.selectedDay,
    weekNumbers: true,
    onChange: (ev) => ctx.send({ type: "day", value: ev.target.value }),
});

// Imperative
const cal = gui.calendar({
    value: "2026/12/09",
    onChange: (ev) => console.log("Selected:", ev.target.value),
});
```
