# Basics & Inputs (`@onde/gui-iup`)

Covers the 7 foundational controls shown in Tab 1 (*Basics & Inputs*) of
[examples/gui-gallery/tabs/basics.js](../../../examples/gui-gallery/tabs/basics.js).

> [← GUI Reference Home](README.md) · [Next: Lists, Ranges & Dates →](lists.md)

---

## `label`

Static or dynamically updated text display.

- **Declarative:** `h.label(text?, props?)` or `h.label(props)`
- **Imperative:** `gui.label(text?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `text` / `title` | `string` | `TITLE` | Displayed text (supports `\n` multi-line). |
| `font`, `align`, `fgColor`, `bgColor`, `expand`, `size` | — | `CommonProps` | See [CommonProps](README.md#common-props--properties-commonprops). |

```js
// Declarative
h.label(`Tasks left: ${model.remaining}`, {
    font: "Helvetica, Bold 14",
    align: "center",
    expand: "horizontal",
});

// Imperative
const lbl = gui.label("Ready", { font: "Helvetica, Bold 14", align: "center", expand: "horizontal" });
lbl.title = "Done!";
```

**Pitfalls & Platform Notes:**
- On macOS, AppKit normally resets attributed label styling when `TITLE` changes; `@onde/gui-iup` caches `font`, `align`, and `fgColor` and re-applies them automatically.
- If a label changes width dynamically (e.g., `"RGB: 1 2 3"` → `"RGB: 255 255 255"`), give it a fixed width (`size: "180x"`) or `expand: "horizontal"` so neighboring controls don't jitter during live drags.

---

## `button`

Native OS push button. Defaults to `expand: "no"` so buttons stay compact unless stretched.

- **Declarative:** `h.button(text?, props?)` or `h.button(props)`
- **Imperative:** `gui.button(text?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `text` / `title` | `string` | `TITLE` | Button caption. |
| `active` | `boolean` | `ACTIVE` | Set `false` to disable clicks and dim the button. |
| `flat` | `boolean` | `FLAT` | Borderless flat button style. |
| `onClick` | `EventHandler` | `ACTION` | Fires when clicked (`ev.target`). |

```js
// Declarative
h.button(`Clicked ${model.count}×`, {
    size: "120x30",
    tip: "Increment counter",
    active: !model.busy,
    onClick: () => ctx.send({ type: "inc" }),
});

// Imperative
const btn = gui.button("Save", { size: "100x30", onClick: () => save() });
btn.active = false;
```

**Pitfalls:**
- Native OS buttons do not accept CSS styling (`border-radius`, gradients, `:hover`). For custom-styled buttons, use [`surface`](surface.md#surface).

---

## `text`

Single-line, password, read-only, or multi-line native text input.

- **Declarative:** `h.text(props?)`
- **Imperative:** `gui.text(options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `value` | `string` | `VALUE` | Current text content. |
| `placeholder` | `string` | `CUEBANNER` | Hint text shown when empty. |
| `multiline` | `boolean` | `MULTILINE` | Enable multi-line scrollable text area (set before map). |
| `password` | `boolean` | `PASSWORD` | Mask characters (single-line only, set before map). |
| `readonly` | `boolean` | `READONLY` | Prevent editing while keeping text selectable/copyable. |
| `visibleColumns` / `visibleLines` | `number` | `VISIBLECOLUMNS` / `VISIBLELINES` | Preferred width in characters / height in lines. |
| `padding` | `string` | `PADDING` | Inner margin `"HxV"` (creation-time on Cocoa). |
| `formatting` | `boolean` | `FORMATTING` | Enable formatted text (required by `MARKDOWNVALUE`; creation-time). |
| `wordWrap` | `boolean` | `WORDWRAP` | Wrap long lines (creation-time; especially important for formatted documents). |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires on edits; read `ev.target.value`. |

```js
// Declarative
h.text({
    value: model.draft,
    placeholder: "Type a task...",
    expand: "horizontal",
    onChange: (ev) => ctx.send({ type: "draft", value: ev.target.value || "" }),
});

h.text({ value: model.secret, password: true, expand: "horizontal" });
h.text({ value: model.notes, multiline: true, size: "x100", expand: "yes" });

// Read-only formatted document. MARKDOWNVALUE is applied after mount.
const docRef = { current: null };
h.text({
    ref: docRef,
    value: "",
    readonly: true,
    multiline: true,
    expand: "yes",
    formatting: true,
    wordWrap: true,
    padding: "8x8",
    font: "Helvetica, 12",
});

// Imperative
const input = gui.text({ placeholder: "Username", expand: "horizontal" });
input.on("change", (ev) => console.log("Typed:", ev.target.value));
input.value = "alice";
```

**Pitfalls:**
- `multiline` and `password` are creation-time IUP attributes—do not toggle them dynamically on an existing `text` element; mount separate inputs instead.
- `formatting`, `wordWrap` and `padding` are also creation-time on Cocoa. Set them in the `h.text`/`gui.text` options before mapping; setting them later silently has no effect.
- In MVU, always feed `ev.target.value` back into your model inside `onChange` so controlled `value` stays in sync with the cursor.
- To render Markdown, set `formatting: true` before map, then `el.set("MARKDOWNVALUE", markdown)` after mount. Without `wordWrap`, a large document can trigger an AppKit `NSLayoutConstraint` warning. Formatting is document-level only—there is no per-token coloring, line-number gutter or clickable link inside the text widget.
- Programmatic focus uses `el.focus()` or `gui.focus(el)`. IUP processes it after the main loop regains control, and ignores unmapped/inactive elements; call it after the widget is visible (see the focus note in the reference home).

---

## `toggle`

Native checkbox, or a radio option when placed inside a [`radio`](#radio) container.

- **Declarative:** `h.toggle(title?, props?)` or `h.toggle(props)`
- **Imperative:** `gui.toggle(title?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `text` / `title` | `string` | `TITLE` | Checkbox caption. |
| `checked` | `boolean` | `VALUE` (`"ON"` / `"OFF"`) | Current checked state. |
| `onChange` | `EventHandler` | `VALUECHANGED_CB` | Fires when toggled; read `ev.target.checked`. |
| `onClick` | `EventHandler` | `ACTION` | Fires on click with `ev.checked` (`boolean`). |

```js
// Declarative
h.toggle("Enable feature", {
    checked: model.enabled,
    onChange: (ev) => ctx.send({ type: "toggle", checked: ev.target.checked }),
});

// Imperative
const cb = gui.toggle("Remember me", {
    checked: true,
    onChange: (ev) => console.log("checked:", ev.target.checked),
});
cb.checked = false;
```

---

## `radio`

Mutually exclusive radio-button group wrapping a single container (typically `hbox` or `vbox`) of
[`toggle`](#toggle) controls.

- **Declarative:** `h.radio(props?, child)` or `h.radio(child, props?)`
- **Imperative:** `gui.radio(child?, options?)`

```js
// Declarative
h.radio(
    h.hbox({ gap: 10 }, [
        h.toggle("Small", {
            checked: model.preset === "Small",
            onChange: (ev) => ev.target.checked && ctx.send({ type: "preset", value: "Small" }),
        }),
        h.toggle("Medium", {
            checked: model.preset === "Medium",
            onChange: (ev) => ev.target.checked && ctx.send({ type: "preset", value: "Medium" }),
        }),
        h.toggle("Large", {
            checked: model.preset === "Large",
            onChange: (ev) => ev.target.checked && ctx.send({ type: "preset", value: "Large" }),
        }),
    ]),
);

// Imperative
const r1 = gui.toggle("Small", { checked: true });
const r2 = gui.toggle("Medium");
const group = gui.radio(gui.hbox([r1, r2], { gap: 10 }));
```

**Pitfalls:**
- When switching radio options, `onChange` can fire on both the deselected and newly selected toggle—guard with `if (ev.target.checked)` so you only dispatch the newly selected choice.

---

## `link`

Clickable native hyperlink that opens a URL in the OS default browser.

- **Declarative:** `h.link(url, title?, props?)` or `h.link(props)`
- **Imperative:** `gui.link(url?, title?, options?)`

| Prop | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `url` | `string` | `URL` | Target URL. |
| `title` / `text` | `string` | `TITLE` | Link caption (defaults to `url`). |
| `onClick` | `EventHandler` | `ACTION` | Fires when clicked. |

```js
// Declarative
h.link("https://github.com/gen2brain/iup-go", "IUP 4.1.0 Project ↗", {
    onClick: () => ctx.send({ type: "status", text: "Opened link" }),
});

// Imperative
const lnk = gui.link("https://example.com", "Visit Example");
```

---

## `separator`

Thin native visual divider line (horizontal inside `vbox`, vertical inside `hbox`).

- **Declarative:** `h.separator()`
- **Imperative:** `gui.separator()`

```js
// Declarative
h.vbox({ gap: 8 }, [h.label("Section A"), h.separator(), h.label("Section B")]);

// Imperative
const panel = gui.vbox([gui.label("Section A"), gui.separator(), gui.label("Section B")], { gap: 8 });
```
