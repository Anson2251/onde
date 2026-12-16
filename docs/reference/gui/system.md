# Menus, Native Dialogs & System Utilities (`@onde/gui-iup`)

Covers all 13 menu, modal dialog, and OS utility widgets shown in Tab 6 (*Dialogs & System*) of
[examples/gui-gallery/tabs/system.js](../../../examples/gui-gallery/tabs/system.js).

> [← Layouts & Containers](layouts.md) · [GUI Reference Home](README.md) · [Next: Canvas, Surface & CSS →](surface.md)

---

## Menus (`menu`, `submenu`, `item`, `menuSeparator`)

Build native OS menu bars (attached to `dialog`'s `menu` prop) or tray menus.

- **Declarative:** `h.menu(children[])`, `h.submenu(title, menuChild)`, `h.item(title, props?)`, `h.menuSeparator()`
- **Imperative:** `gui.menu(children[])`, `gui.submenu(title, menuChild)`, `gui.item(title, options?)`, `gui.menuSeparator()`

```js
// Declarative
const menuBar = h.menu([
    h.submenu(
        "File",
        h.menu([
            h.item("Open...", { onClick: () => pickFile() }),
            h.menuSeparator(),
            h.item("Quit", { onClick: () => ctx.quit(0) }),
        ]),
    ),
]);
h.dialog({ title: "App", menu: menuBar }, [h.label("Body")]);

// Imperative
const fileMenu = gui.menu([
    gui.item("Open...", { onClick: () => pickFile() }),
    gui.menuSeparator(),
    gui.item("Quit", { onClick: () => gui.quit(0) }),
]);
const bar = gui.menu([gui.submenu("File", fileMenu)]);
const dlg = gui.dialog({ title: "App", menu: bar, children: [gui.label("Body")] });
```

**Menu shortcuts.** Add the accelerator to the item title after a literal tab:
`"Save\tCtrl+S"`, `"Run\tF5"`, `"Toggle Breakpoint\tF9"`. `Ctrl` and `Sys` both map to ⌘ on
macOS (`Shift` and `Alt` also work). Accelerators are installed only while the menu is attached to
a dialog's menu bar—not for a detached popup menu.

```js
h.item("Save\tCtrl+S", { onClick: () => save() });
h.item("Quit\tCtrl+Q", { onClick: () => ctx.quit(0) });
```

**Popup menu lifetime is automatic.** Native callbacks are drained after the current JavaScript
callback returns, including the `ACTION` of an item clicked in a `menu.popup()` popup. `gui-iup`
keeps the menu and its item closures alive for that drain if you call `destroy()` right after
`popup()` returns. You can use normal `using`/`finally` cleanup without a manual timer:

```js
const menu = gui.menu([gui.item("Copy", { onClick: copySelection })]);
menu.popup(gui.constants.IUP_MOUSEPOS, gui.constants.IUP_MOUSEPOS);
menu.destroy(); // queued menu-item callbacks still run before teardown finishes
```

---

## Predefined Native Dialogs (Imperative Modals + `using`)

Predefined OS modals are invoked imperatively (`popup()` or `show()`), read their result, and are
destroyed immediately. Because every `GuiElement` implements **`[Symbol.dispose]()`**, prefer
**`using`** so the native handle is always destroyed on scope exit—even if an error is thrown.

In declarative MVU apps, call these helpers from a button or menu `onClick` and forward the result
with `app.send(...)`.

### `fileDialog`

Native Open File, Save File, or Select Folder dialog.

| Option | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `type` / `dialogType` | `"open" \| "save" \| "dir"` | `DIALOGTYPE` | Dialog mode (`gui.DialogType.*`). |
| `title` | `string` | `TITLE` | Window caption. |
| `directory` | `string` | `DIRECTORY` | Initial folder path. |
| `filter` | `string` | `FILTER` | File filter pattern (e.g. `"*.js;*.json"`). |
| `multiple` | `boolean` | `MULTIPLEFILES` | Allow selecting multiple files in `"open"` mode. |

```js
function openFile(app) {
    using dlg = gui.fileDialog({ type: "open", title: "Open File", filter: "*.js;*.json" });
    dlg.popup();
    const cancelled = dlg.get("STATUS") === "-1" || !dlg.value;
    app.send({ type: "status", text: cancelled ? "Cancelled" : `Opened: ${dlg.value}` });
}
```

### `messageDialog`

Native OS alert / confirmation dialog.

| Option | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `type` | `"info" \| "error" \| "warning" \| "question"` | `DIALOGTYPE` | Icon & tone (`gui.MessageType.*`). |
| `buttons` | `"ok" \| "okCancel" \| "retryCancel" \| "yesNo" \| "yesNoCancel"` | `BUTTONS` | Button layout (`gui.MessageButtons.*`). |
| `title` | `string` | `TITLE` | Alert title. |
| `message` / `value` | `string` | `VALUE` | Alert body text. |

```js
function confirmClear() {
    using dlg = gui.messageDialog({
        type: "question",
        buttons: "yesNo",
        title: "Confirm",
        message: "Delete all completed tasks?",
    });
    dlg.popup();
    return dlg.get("BUTTONRESPONSE") === "1"; // "1" = Yes, "2" = No
}
```

### `colorDialog`

Native OS modal color picker (`NSColorPanel` on macOS).

| Option | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` | `string` | `TITLE` | Picker title. |
| `value` / `valueHex` | `string` | `VALUE` / `VALUEHEX` | Initial `"R G B"` or `"#RRGGBB"`. |
| `alpha` | `number` | `ALPHA` | `0..255`. |
| `showAlpha` / `showColorTable` | `boolean` | `SHOWALPHA` / `SHOWCOLORTABLE` | Show alpha slider / palette. |
| `onChange` | `EventHandler` | `COLORUPDATE_CB` | Live updates while dragging inside the picker (`ev.target.value`, `ev.target.valueHex`). |

```js
function pickColor(app, currentRgb) {
    using dlg = gui.colorDialog({ title: "Accent Color", value: currentRgb, showAlpha: true });
    dlg.popup();
    if (dlg.get("STATUS") === "1" && dlg.value) {
        app.send({ type: "color", rgb: dlg.value });
    }
}
```

### `fontDialog`

Native OS font chooser.

```js
function pickFont(app) {
    using dlg = gui.fontDialog({
        title: "Choose Font",
        value: "Helvetica, 14",
        previewText: "The quick brown fox jumps over 0123456789",
    });
    dlg.popup();
    if (dlg.get("STATUS") === "1" && dlg.value) {
        app.send({ type: "font", value: dlg.value });
    }
}
```

### `progressDialog`

Non-modal cancellable native progress dialog. Supports `title`, `description`, `totalCount`,
`count`, `percent`, and `onCancel`. Because its lifetime spans async ticks, keep a reference and
destroy it when finished or cancelled (do not use lexical `using`).

```js
function runBuildProgress(app) {
    let intervalId = null;
    const stop = () => {
        if (intervalId !== null) {
            clearInterval(intervalId);
            intervalId = null;
        }
    };

    const pdlg = gui.progressDialog({
        title: "Building",
        description: "Starting...",
        totalCount: 20,
        count: 0,
        onCancel() {
            stop();
            pdlg.destroy();
            app.send({ type: "status", text: "Build cancelled" });
        },
    });
    pdlg.show();

    let step = 0;
    intervalId = setInterval(() => {
        step += 1;
        if (pdlg.destroyed) {
            stop();
            return;
        }
        pdlg.count = step;
        pdlg.description = `Step ${step} / 20...`;
        if (step >= 20) {
            stop();
            pdlg.destroy();
            app.send({ type: "status", text: "Build finished" });
        }
    }, 120);
}
```

---

## System & Non-Visual Utilities

### `timer`

Native repeating timer integrated with `onde:loop` (starts running automatically).

```js
const t = gui.timer(500, () => app.send({ type: "tick" }));
// Pause or destroy cleanly (e.g. in onClose):
t.run = false;
t.destroy();
```

*(Note: Standard JS `setTimeout` and `setInterval` also work concurrently during `gui.run()`.)*

### `clipboard`

Read and write plain UTF-8 text on the OS clipboard. The plugin keeps one native clipboard
element alive for the GUI session, so the browser-style helpers are safe from menu callbacks and
other nested event loops:

```js
gui.clipboard.writeText("Copied from onde!");
const text = gui.clipboard.readText(); // "" when the clipboard has no text

// Legacy element API for advanced clipboard attributes and explicit lifetime:
{
    using clip = gui.clipboard();
    clip.text = "Copied from onde!";
    console.log(clip.textAvailable ? clip.text : "(empty)");
}
```

`gui.clipboard.writeText(text)` requires a JavaScript string and replaces the clipboard contents;
`gui.clipboard.readText()` returns a string (empty when unavailable). They are synchronous; the
separate `gui.clipboard()` call still returns an explicitly disposable native element.

### `tray`

Native system tray / macOS menu bar status item.

| Option | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` / `tip` | `string` | `TITLE` / `TIP` | Status item label and hover tooltip. |
| `menu` | `GuiElement \| null` | `MENU` | Dropdown menu (`gui.menu`). |
| `visible` | `boolean` | `VISIBLE` | Show or hide status item. |
| `onClick` | `EventHandler` | `TRAYCLICK_CB` | Receives `ev.button`, `ev.pressed`, `ev.doubleClick`. |

```js
const trayMenu = gui.menu([gui.item("Quit", { onClick: () => gui.quit(0) })]);
const tray = gui.tray({
    title: "onde",
    tip: "Background Monitor",
    menu: trayMenu,
    onClick: (ev) => console.log("Tray click:", ev.button, ev.doubleClick),
});
// On shutdown: tray.visible = false; tray.destroy();
```

### `notify`

Native OS desktop notification.

| Option | Type | IUP Attribute | Notes |
| --- | --- | --- | --- |
| `title` / `body` | `string` | `TITLE` / `BODY` | Notification heading and message. |
| `icon` | `string` | `ICON` | Optional icon name/path. |
| `timeout` | `number` | `TIMEOUT` | Display duration in milliseconds. |
| `silent` | `boolean` | `SILENT` | Suppress notification sound. |
| `onAction` / `onDismiss` | `EventHandler` | `NOTIFY_CB` / `DISMISS_CB` | Receive `ev.actionIndex`. |

```js
const n = gui.notify({
    title: "Build Complete",
    body: "All tests passed.",
    onAction: () => app.send({ type: "status", text: "Notification clicked" }),
});
n.show();
```

**Pitfalls:**
- If you attach `onAction` or `onDismiss` callbacks to `notify`, do **not** wrap it in lexical `using`—destroying the element immediately after `show()` unregisters its callbacks before the user can click the notification.
