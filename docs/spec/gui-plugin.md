# `@onde/gui-iup` Native GUI Plugin Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0017](../adr/0017-gui-plugin.md), [ADR-0014](../adr/0014-loop-sources.md), [ADR-0012](../adr/0012-plugins.md), [GUI Plugin Plan](../plans/gui-plugin-plan.md), [GUI Guide](../guides/gui.md), [GUI Plugin Reference](../reference/gui/plugin.md), [GUI Surface Specification](gui-surface.md)

---

## 1. Scope & Terminology

This specification normatively defines the packaging layout, manifest-driven native loader, portable C shim ABI, `onde:loop` blocking wait/drain integration, FFI safety invariants, unified event dispatcher, typed `Element` proxy, declarative MVU reconciler (`h` / `mount` / `app`), dynamic collection factory (`gui.factory`), and platform backend patch requirements for `@onde/gui-iup` (`packages/gui-iup/`).

The keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are interpreted as in RFC 2119. 2D canvas drawing (`gui.canvas`), `Onde-CSS-1`, `gui.theme`, and `gui.surface` are specified in [gui-surface.md](gui-surface.md).

---

## 2. Packaging, Artifact Layout & Manifest-Driven Loader

### 2.1 Single-`cdylib` Archive (`onde-plugin/1`)

`@onde/gui-iup` MUST be packaged by `scripts/pack.sh` into a target-tagged `.tar.zst` archive (`onde-plugin/1`) containing:

- `onde.plugin.json`: `format: "onde-plugin/1"`, `name: "@onde/gui-iup"`, `version` (from `package.json`), `target`, `engines: { "onde": ">=0.1.0" }`, `artifacts.native.dylib`.
- `package.json`, `LICENSE`, `index.js`, `index.d.ts`, `lib/{binding,enums,events,widgets,css,theme,canvas,surface,htmlview,declarative,factory}.js`, and one combined native library.

The combined library MUST statically link pinned `gen2brain/iup-go` (`IUP 4.1.0`, commit `f510b348f2669f2589b21b229508dd52f2a8072f`) together with `shim/gui_shim.c` and the host's `shim/gui_wait_<os>` unit into one image with zero third-party runtime dependencies:

| Target Family | `artifacts.native.dylib` | IUP Backend | Status |
| --- | --- | --- | --- |
| `aarch64-apple-darwin`, `x86_64-apple-darwin` | `lib/libonde_gui.dylib` | Cocoa (`-Wl,-force_load` on `libiup.a`; OS frameworks `Cocoa`, `CoreFoundation`, `QuartzCore`, `ImageIO`, `SystemConfiguration`, `UserNotifications`, `CoreLocation`) | Phase 1 (implemented) |
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | `lib/libonde_gui.so` | GTK4 (optional GTK3) | Phase 2 (planned) |
| `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` | `lib/onde_gui.dll` | Win32 (`/MD` UCRT) | Phase 3 (planned) |

On macOS, `scripts/build.sh` MUST build `libiup.a` with `-DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DCMAKE_BUILD_TYPE=RelWithDebInfo` (avoiding `Release`'s LTO bitcode which fails under AppleClang `-Wl,-force_load`), link with `-Wall -Wextra -Werror -Wl,-install_name,@rpath/libonde_gui.dylib`, run `strip -x`, and verify exported symbols (`_gui_open`, `_gui_wait_until`, `_gui_drain`, `_IupOpen`, `_IupStoreAttribute`, `_IupDialog`).

### 2.2 Manifest-Driven Resolution Order (`lib/binding.js`)

`resolveLibPath()` MUST resolve the native library in strict order without hardcoding OS prefixes into application code:

1. If `process.env.ONDE_GUI_LIB` is non-empty, return `path.resolve(process.env.ONDE_GUI_LIB)`.
2. Call `onde:plugin.resolve("@onde/gui-iup")` and `onde:plugin.manifest("@onde/gui-iup")`. If `manifest.artifacts.native.dylib` is present, return `path.join(dir, rel)`; otherwise return `path.join(dir, "lib", defaultLibFilename())`.
3. Only if `onde:plugin` throws an error with `error.code === "ERR_PLUGIN_NOT_FOUND"` MAY the loader fall back to `path.resolve(__dirname, defaultLibFilename())` (local repository development). All other errors MUST be rethrown.

---

## 3. Native C Shim ABI (`shim/gui_shim.h`)

### 3.1 Export Visibility & Fixed-Width Types

Every exported symbol in `gui_shim.h` MUST be annotated with `ONDE_GUI_EXPORT` (`__declspec(dllexport)` on `_WIN32`, `__attribute__((visibility("default")))` elsewhere). Exported signatures MUST use fixed-width types (`int32_t`, `int64_t`, `uint8_t`, `size_t`, `intptr_t`, `void*`) and MUST NOT use `long`. Opaque `onde:loop` waker tokens MUST use `intptr_t` (`ffi.isize` in JS).

### 3.2 `GuiCallbackKind` & `GuiDispatch`

```c
typedef void (*GuiDispatch)(
    void* target, const char* callback,
    int32_t msg, int32_t arg1, int32_t arg2, int32_t arg3, int32_t arg4
);
```

| `GuiCallbackKind` | Value | Native IUP C Signature | `arg1..arg4` Mapping & Return |
| --- | --- | --- | --- |
| `GUI_CB_VOID` | `0` | `int (Ihandle*)` | `0, 0, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_CLOSE` | `1` | `int (Ihandle*)` | `0, 0, 0, 0`; **MUST return `IUP_IGNORE`** so JS owns close-veto and destruction |
| `GUI_CB_INT` | `2` | `int (Ihandle*, int a)` | `a, 0, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_INT2` | `3` | `int (Ihandle*, int a, int b)` | `a, b, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_LIST_ACTION` | `4` | `int (Ihandle*, char* text, int item, int state)` | `item, state, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_INT_STR` | `5` | `int (Ihandle*, int a, char* s)` | `a, 0, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_STR` | `6` | `int (Ihandle*, char* s)` | `0, 0, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_INT2_STR` | `7` | `int (Ihandle*, int a, int b, char* s)` | `a, b, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_INT3` | `8` | `int (Ihandle*, int a, int b, int c)` | `a, (b & 0xFFFF) \| ((c & 0xFFFF) << 16), 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_PTR_INT2` | `9` | `int (Ihandle*, Ihandle* other, int x, int y)` | `x, y, 0, 0` (`IUP_DEFAULT`) |
| `GUI_CB_BUTTON` | `10` | `int (Ihandle*, int btn, int pressed, int x, int y, char* status)` | `x, y, (btn & 0xFF) \| ((pressed ? 1 : 0) << 8), gui_pack_status(status)` |
| `GUI_CB_MOTION` | `11` | `int (Ihandle*, int x, int y, char* status)` | `x, y, gui_pack_status(status), 0` (tail-coalesced) |
| `GUI_CB_WHEEL` | `12` | `int (Ihandle*, float delta, int x, int y, char* status)` | `x, y, (int32_t)(delta * 1000.0f), gui_pack_status(status)` |

### 3.3 Exported Shim Functions & Internal Contracts

| Symbol | Signature | Normative Contract |
| --- | --- | --- |
| `gui_open` | `int32_t (void)` | Idempotent; calls `gui_os_init()`, `IupOpen(NULL, NULL)`, and sets `UTF8MODE="YES"` + `UTF8MODE_FILE="YES"`. Returns `0` on success (`IUP_NOERROR` or `IUP_OPENED`), else IUP error code. |
| `gui_close` | `void (void)` | Clears `g_dispatch`, frees registration table, resets ring buffer and `g_signal_waker = -1`, calls `gui_os_cleanup()`, and invokes `IupClose()` if opened. |
| `gui_dispatch` | `void (GuiDispatch)` | Installs or clears (`NULL`) the single process-wide dispatcher callback. |
| `gui_on` | `int32_t (void* el, const char* cb, int32_t kind, int32_t msg)` | Validates `(cb, kind)` against the static trampoline table, inserts or updates `(el, cb)` in the growable registry, and binds the C trampoline via `IupSetCallback`. Returns `1` on success, `0` on invalid pair or allocation failure. |
| `gui_off` | `void (void* el, const char* cb)` | Clears `IupSetCallback(el, cb, NULL)` and compacts `(el, cb)` out of the registry. |
| `gui_forget` | `void (void* el)` | Unbinds and removes every registry entry for `el` and marks any queued `GuiPending` records targeting `el` as `dropped = 1`. |
| `gui_wait_until` | `int32_t (int32_t ms, intptr_t waker, intptr_t signal)` | Implemented by `gui_wait_<os>`. Blocks up to `ms` (`< 0` = infinite) until a native GUI event or `waker` fires; returns `1` if `gui_queue_count() > 0`, else `0`. |
| `gui_drain` | `int32_t (int32_t budget)` | Delivers at most `budget > 0 ? budget : 32` non-dropped events via `g_dispatch`. Updates latency stats. If items remain after `budget`, signals `g_signal_waker`. Returns remaining `g_pending_count`. |
| `gui_queue_count` | `int32_t (void)` | Returns current ring-buffer count `g_pending_count`. |
| Diagnostics | `gui_latency`, `gui_latency_reset`, `gui_wait_count`, `gui_wait_reset`, `gui_signal_writes` | `gui_latency()` returns JSON `{"count":N,"min":M,"avg":A,"max":X}` in milliseconds; counters use `int64_t`. |

**Mandatory Shim Invariants:**
- **Zero JS re-entrancy:** Native IUP trampolines MUST NOT invoke JavaScript. They MUST only enqueue into the ring buffer, call `gui_os_signal_waker(g_signal_waker)`, and return immediately.
- **Growable registry:** Starts at `GUI_INITIAL_ENTRIES = 128` (`GUI_NAME_MAX = 32`) and doubles via `realloc` on demand.
- **Bounded ring buffer:** Fixed capacity `GUI_QUEUE_CAP = 512`. On overflow, `gui_enqueue` MUST advance `g_head` (dropping the oldest entry) so recent input is preserved. Dropped tombstones MUST be skipped by `gui_drain` without consuming `budget`.
- **Platform hooks (`gui_wait_<os>`):** Each OS backend implements `gui_os_init()`, `gui_os_cleanup()`, `gui_os_signal_waker(intptr_t)`, `gui_os_now_ms()`, and `gui_wait_until(...)`, calling `gui_wait_tick()` and `gui_set_signal_waker(signal)`.

---

## 4. Event-Loop Integration (`onde:loop`)

`gui.run({ quitOnLastWindow = true, handleSignals = true } = {})` MUST call `open()`, return `Promise.resolve(0)` immediately if already running, attach `SIGINT`/`SIGTERM` listeners calling `quit(0)` when `handleSignals !== false`, and register one blocking source via `onde:loop.register`:

```js
state.source = loop.register({
    wait: (ms, waker, signal) =>
        symbols.gui_wait_until(ms, BigInt(waker), BigInt(signal)) !== 0,
    drain: (budget) => { symbols.gui_drain(budget); },
});
```

### 4.1 macOS Cocoa Wait Contract (`shim/gui_wait_cocoa.m`)

1. Wrap `gui_wait_until` in `@autoreleasepool` and call `gui_wait_tick()`.
2. When `waker >= 0`, attach `waker` (`int` fd) once to `CFRunLoopGetCurrent()` in `kCFRunLoopDefaultMode` via `CFFileDescriptor` (`closeOnInvalidate = false`), store `signal` via `gui_set_signal_waker`, and re-arm `CFFileDescriptorEnableCallBacks(..., kCFFileDescriptorReadCallBack)` both inside the one-shot callback and on every `gui_wait_until` entry.
3. Call `IupFlush()` before sleeping; if `gui_queue_count() > 0`, return `1` immediately.
4. Sleep with `[[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:deadline]` (`distantFuture` when `ms < 0`) so AppKit `NSTimer`s backing `IupTimer` fire on schedule.
5. Call `IupFlush()` after waking and return `gui_queue_count() > 0 ? 1 : 0`.
6. The shim MUST NOT read from `waker`; `onde`'s reactor drains the waker pipe after `wait()` returns. `gui_os_cleanup()` MUST remove the `CFRunLoopSource` and invalidate/release the `CFFileDescriptor`.

### 4.2 Linux & Windows Portability Contracts (Phases 2 & 3)

- **Linux (`gui_wait_gtk.c`):** MUST integrate `g_main_context_default()` (`prepare` → `query` → POSIX `poll()` with `(int)waker` → `check` → `dispatch` → `IupFlush()`), never reading `waker`.
- **Windows (`gui_wait_win32.c`):** MUST accept a Win32 Event `HANDLE` in `intptr_t waker`/`signal`, wait via `MsgWaitForMultipleObjects(..., QS_ALLINPUT)`, pump via `PeekMessageW`/`TranslateMessage`/`DispatchMessageW` + `IupFlush()`, and signal via `SetEvent`.

---

## 5. Mandatory FFI Safety Invariants (`lib/binding.js`, `lib/widgets.js`)

1. **No raw-pointer attribute/global writes:** `IupSetAttribute` and `IupSetGlobal` MUST NOT be bound in `lib/binding.js` because they retain caller `const char*` pointers that dangle once `onde:ffi` frees temporary call buffers. All writes MUST go through `IupStoreAttribute`, `IupStoreGlobal`, `IupSetStrAttributeId`, or `IupSetStrAttributeId2`.
2. **No native main loop:** `IupMainLoop` and `IupLoopStepWait` MUST NOT be bound; `onde:loop` always owns scheduling.
3. **Non-varargs container creation:** Variadic IUP containers (`IupVbox`, `IupHbox`, `IupGridBox`, `IupZbox`, `IupMultiBox`, `IupCbox`, `IupTabs`, `IupMenu`) MUST be declared with single-argument signature `[IH] -> IH`, constructed empty via `ctor(null)`, and populated with `IupAppend(container, child)`. Variadic FFI calls MUST NOT be used (prevents `ERR_FFI_SHAPE_LIMIT`).
4. **Canonical callback validation:** `resolveCallback(kind, prop)` strips a leading `on` (case-insensitive) and looks up the widget's table (`WIDGET_CALLBACKS[kind] || COMMON_CALLBACKS`). Unknown event names MUST throw `TypeError`.
5. **Redundant-write guards:** Writing `text.value` or `colorBrowser.rgb` MUST skip `IupStoreAttribute` when the current attribute equals the incoming string (prevents caret reset on `IupText` and wheel flicker on `IupColorBrowser`).

---

## 6. Unified Event Dispatcher & Deferred Teardown (`lib/events.js`)

Both Elm-style message enums and inline JS closures MUST share one process-wide `ffi.Callback` (`state.dispatchCallback`) registered via `gui_dispatch(callback.ptr)`:

- **Positive `msgId` (`>= 1`):** Registered from positive-integer `gui.enum()` variants (`isMessage(handler)`). Dispatched to `gui.dispatch(handler)` as `handler(msgVariantOrId, ev)`.
- **Negative `msgId` (`<= -1`, decrementing from `-1`):** Auto-minted for inline functions, stored in `state.closures` and tracked per-element in `el.closureIds` (`IUP callback name -> id`). Re-attaching, calling `off()`, or calling `forgetElement()` MUST delete superseded closure IDs from `state.closures`.
- **Sentinel `msgId = 0`:** Used by `dialog` default registrations (`CLOSE_CB` via `registerDefaultClose` and `APPEARANCECHANGED_CB` via `registerDefaultAppearance`). Calling `off("close")` or `off("appearancechange")` on a `dialog` MUST restore the sentinel registration rather than unbinding the callback.

**Dispatch & Lifecycle Rules:**
- User handler exceptions MUST be caught inside `handleDispatchedEvent` and rethrown via `setImmediate(() => { throw error; })` so exceptions never unwind across the `libffi` boundary.
- `APPEARANCECHANGED_CB` MUST notify all `state.appearanceHooks` with `ev.dark` (isolating hook errors).
- `CLOSE_CB` MUST treat a handler return value of `false` or `constants.IUP_IGNORE` as a veto; otherwise it MUST destroy `target` (if not already destroyed) and invoke `quit(0)` if `state.running && state.quitOnLastWindow && state.dialogs.size === 0`.
- **Deferred teardown:** `state.inDispatch` MUST remain `true` for the entire `handleDispatchedEvent` frame (including `CLOSE_CB`). If `quit(code = 0)` is called while `state.inDispatch === true`, it MUST defer via `setImmediate(() => quit(exitCode))` so the active `ffi.Callback` trampoline unwinds cleanly before `dispatchCallback.close()`.
- **Open hooks:** after `gui_open()` succeeds and `state.opened` becomes true, `open()` MUST invoke each `state.openHooks` callback (isolating errors). The clipboard's standby element uses this hook so it exists before any popup/menu tracking begins; `addOpenHook(fn)` registers and unregisters one.
- **Automatic popup-menu lifetime:** after `Element.popup()` returns for a `menu`, the wrapper MUST keep that menu and its item closures alive through one timer turn before honoring `destroy()`. This lets queued menu-item `ACTION` callbacks drain before teardown; calling `menu.destroy()` immediately after `popup()` MUST be safe without application-level timers.
- **Teardown sequence (`teardown()`):** detach `SIGINT`/`SIGTERM` → `state.source.unregister()` → destroy remaining dialogs in `state.dialogs` → clear `dialogs`, `byHandle`, `closures`, `messages`, reset `nextClosureId = -1` → run `state.teardownHooks` → `gui_dispatch(null)` + `dispatchCallback.close()` → `gui_close()` (if opened) → resolve `run()` Promise with `exitCode`.

---

## 7. `Element` Proxy, Typed Properties, Enums & Auto-Layout (`lib/widgets.js`, `lib/enums.js`)

### 7.1 `Element` Proxy & Disposal

`wrapElement(handle, kind)` throws `Error` if `handle === null`, stores the `Proxy` in `state.byHandle` keyed by `handle.address.toString()`, and enforces:
- Own properties/methods and `Symbol` keys delegate directly to the underlying `Element` instance.
- Writing `/^on[A-Z]/` attaches/detaches the canonical event handler.
- Reading/writing whitelisted keys in `TYPED_PROPS` (plus widget-specific virtual properties `list.items`, `table.headers`, `table.rows`, `clipboard.text`, `dialog`/`tray` `.menu`, `popover.anchor`) encodes/decodes via `setTypedProperty`/`getTypedProperty`.
- Writing any non-whitelisted property MUST throw `TypeError`; callers MUST use `.set(attr, val)` / `.get(attr)` / `.setId` / `.getId` / `.setId2` / `.getId2` for raw IUP attributes.
- `Element.prototype[Symbol.dispose]()` MUST delegate to `destroy()`. `destroy()` is idempotent: marks `destroyed = true`, invokes `_destroyHooks` in LIFO order, calls `forgetElement(this)`, deletes from `state.byHandle` and `state.dialogs`, and calls `IupDestroy(this.handle)`.

### 7.2 Validated String-Literal Enums & Message Enums

`gui.enum(name, variants)` returns a frozen object of branded `MessageVariant` objects (`[ENUM]`, `name`, `value`, `toString()`, `[Symbol.toPrimitive]()`). Attribute enums use validated lowercase JS string literals mapped bidirectionally to uppercase IUP strings (rejecting invalid strings/types with `TypeError`):

| Enum | JS Literal Values | Target IUP Attribute (Scope) |
| --- | --- | --- |
| `Align` | `"left" \| "center" \| "right" \| "top" \| "bottom"` | `ALIGNMENT` (`ALEFT`..`ABOTTOM`) |
| `Expand` | `"no" \| "yes" \| "horizontal" \| "vertical" \| "horizontalFree" \| "verticalFree"` | `EXPAND` |
| `Resize` | `"no" \| "yes"` (boolean `resizable` also accepted) | `RESIZE` |
| `Orientation` | `"horizontal" \| "vertical"` | `ORIENTATION` (default) |
| `DialOrientation` | `"horizontal" \| "vertical" \| "circular"` | `ORIENTATION` (`dial` only) |
| `ExpanderState` | `"open" \| "close"` | `STATE` (`expander` only) |
| `BarPosition` | `"top" \| "bottom" \| "left" \| "right"` | `BARPOSITION` |
| `Direction` | `"north" \| "south" \| "east" \| "west"` | `DIRECTION` |
| `SelectionMode` | `"none" \| "single" \| "multiple"` | `SELECTIONMODE` |
| `Placement` | `"top" \| "bottom" \| "left" \| "right"` | `PLACEMENT` |
| `DialogType` | `"open" \| "save" \| "dir"` | `DIALOGTYPE` (`fileDialog` only) |
| `MessageType` | `"info" \| "error" \| "warning" \| "question"` | `DIALOGTYPE` (`messageDialog` only) |
| `MessageButtons` | `"ok" \| "okCancel" \| "retryCancel" \| "yesNo" \| "yesNoCancel"` | `BUTTONS` |

### 7.3 Sizing, Non-Inheritable Spacing & Auto `MINSIZE`

- `size` maps to `RASTERSIZE` (logical points/pixels across all backends). `button` defaults `EXPAND="NO"` unless `expand` is explicitly provided.
- `margin` on `vbox`/`hbox`/`grid`/`multiBox` maps to non-inheritable `NMARGIN`; `gap` on `vbox`/`hbox`/`grid` maps to `NGAP`; `gapHoriz`/`gapVert` on `multiBox` map to `NGAPHORIZ`/`NGAPVERT`.
- `dialog.show()` and `dialog.showXY()` MUST clear `USERSIZE` (`IupStoreAttribute(handle, "USERSIZE", null)`) after showing and invoke `applyAutoMinSize(el)`.
- **`applyAutoMinSize(el)`:** For non-destroyed dialogs with `shrink !== true`, compute `minW = max(1, child.NATURALSIZE.w + decorW, explicitMinSize?.w)` and `minH = max(1, child.NATURALSIZE.h + decorH, explicitMinSize?.h)` where `decor = max(0, RASTERSIZE - CLIENTSIZE)`. Store `_ONDE_EXPLICIT_MINSIZE`, write `MINSIZE` (and `MAXSIZE` if set) unconditionally, and if `RASTERSIZE < min`, immediately grow `RASTERSIZE` to `max(raster, min)`, call `IupRefresh`, clear `USERSIZE`, and re-apply `MINSIZE`/`MAXSIZE`.

### 7.4 Exported Widget Inventory (`index.js`)

- **Containers (19):** `dialog`, `vbox`, `hbox`, `grid`, `zbox`, `radio`, `expander`, `multiBox`, `cbox`, `sbox`, `backgroundBox`, `detachBox`, `popover`, `frame`, `scroll`, `tabs`, `split`, `fill`, `space`.
- **Controls (19):** `label`, `button`, `text`, `toggle`, `list`, `progress`, `slider`, `separator`, `link`, `datePick`, `calendar`, `tree`, `table`, `dial`, `colorBar`, `colorBrowser`, `canvas`, `surface`, `htmlview`.
- **Menus & predefined dialogs (9):** `menu`, `submenu`, `item`, `menuSeparator`, `fileDialog`, `messageDialog`, `colorDialog`, `fontDialog`, `progressDialog`.
- **Non-visual & system (4):** `timer` (sets `TIME`, attaches optional `tick` handler, starts with `RUN=YES`), `clipboard`, `tray`, `notify`.
- `clipboard()` remains a disposable native clipboard element for advanced attributes. The exported function also owns one lazily created standby clipboard handle for the GUI session, exposed as synchronous `clipboard.writeText(text)` and `clipboard.readText()`. `writeText` MUST require a string, clear the clipboard, then set `TEXT`; the standby handle MUST be destroyed by a `state.teardownHooks` callback so menu callbacks and other nested loops never create/destroy a clipboard just to write text.
- **`htmlview` (optional LiteHTML integration):** a `surface`-like leaf widget backed by the optional `@onde/litehtml` plugin. `@onde/gui-iup` MUST load without LiteHTML installed; the plugin MUST be required lazily only when `self.htmlview()` / `h.htmlview` first creates a view. If the plugin is absent, that call MUST throw an `Error` naming `@onde/litehtml`. The widget injects a generated master CSS before the caller's HTML: it exposes `gui.theme`'s built-in `--sys-*` variables to LiteHTML, styles generic HTML elements, relies on inherited foreground color for headings and body content, and regenerates that theme CSS when `gui.theme` changes while preserving `scrollTop`. It also owns HTML rendering, scrolling, selection gestures, hover cursor mapping, link callbacks and its Copy / Select All context menu; `h.htmlview` and `gui.htmlview` expose equivalent declarative and imperative props.

---

## 8. Declarative UI (`h` / `mount` / `app`) & Collection Factory (`gui.factory`)

### 8.1 VNodes & Reconciliation (`lib/declarative.js`)

- `h(type, props?, ...children)` returns a plain VNode `{ [VNODE]: true, type, key, props, children }` after recursively flattening arrays and stripping `null`, `undefined`, and booleans. For `label`, `button`, `toggle`, and `item`, a single string child folds into `props.text` when `text`/`title` are omitted. Shorthands `h.<widget>` exist for all visual/menu widgets.
- Function components resolve via `type({ ...props, children }, children)` up to max depth `64`, preserving `key` when the returned VNode omits it. External `Element` and `FactoryInstance` children pass through as `{ external: true }` and are detached—never destroyed—when removed.
- `mount(vnode)` returns `{ root, update(nextVNode), destroy() }`. On `patchNode(prevInst, nextVNode)`:
  - Different widget type mounts a replacement subtree (`mount.update` destroys the old root).
  - `patchProps` updates changed props (`Object.is`, shallow array equality for `list.items`/`table.headers`, deep structural equality for `surface` `style`/`icon` respecting `reactiveStyle` identity), removes dropped props, and reconciles `dialog.menu` VNodes and `ref` callbacks/objects.
  - `patchChildren` matches keyed children by `(key, kind)` and unkeyed children positionally then sequentially, detaches/destroys removed children, and synchronizes native order via `IupGetChild` / `IupDetach` / `IupInsert` / `IupAppend` / `IupMap`.
  - **Internal child offset (`INTERNAL_CHILD_OFFSET`):** Native child indices MUST be offset by `+1` for `expander`, `sbox`, `detachBox`, and `split`, whose IUP implementations prepend an internal bar/handle at child index `0`.
  - **Floating `detachBox` preservation:** If `IupGetParent(childHandle)` differs from `parentHandle`, `patchChildren` MUST skip re-inserting that `detachBox` so MVU updates patch the floating window in place until restored.
  - Dialog updates MUST call `refreshContainer()` (`IupRefresh` + `applyAutoMinSize`) so dynamic content updates `MINSIZE`.

### 8.2 Elm-Style MVU (`gui.app`)

`gui.app({ init, update, view, onClose?, show = true, quitOnLastWindow, handleSignals })`:
- Evaluates `init` (value or factory function), mounts `view(model, ctx)`, installs `gui.dispatch` (routing `CLOSE_CB` to `onClose(model, ev, ctx)` if provided, else `send(msg, ev)`), shows dialog root unless `show === false`, and starts `gui.run(...)`.
- `send(msg, ev)` invokes `update(model, msg, ev || null, ctx)`; when the returned model is defined and `!Object.is(next, model)`, schedules at most one `queueMicrotask` re-render per turn. Returns `{ send, getModel, mount, quit, done }`.

### 8.3 Dynamic Collection Factory (`lib/factory.js`)

`gui.factory(spec)` requires `spec.view(state, ctx)` and returns a frozen blueprint `{ mount(options?) -> FactoryInstance }`. Supported containers: `"vbox"` (default), `"hbox"`, `"grid"`, `"tabs"`.

Each item owns `{ key, state, inst, ctx }` where `ctx = { key, index(), send(msg), emit(output), remove() }`:
- Targeted native mutations (`insert`, `push`, `unshift`, `removeAt`, `removeByKey`, `updateByKey`, `updateAt`, `move`, `clear`, `destroy`) mutate only affected child handles via `insertChildAt` / `IupDetach` / `destroyInst` + `refreshContainer`, notifying `onChange(items)` listeners.
- `sync(nextItems)` requires `spec.key(data)`, rejects duplicate keys, removes absent items, updates existing items via `spec.syncItem(prevState, data, ctx)` (falling back to `spec.init(data, ctx)` or `data`), mounts new items, and reorders native handles in place.
- Mutations after `destroy()` MUST throw `Error`.

---

## 9. Platform Backend Patch Requirements

### 9.1 macOS Cocoa Patches (`scripts/build.sh` & `lib/widgets.js`)

1. **`iupcocoa_canvas.m` (`cocoaCanvasUnMapMethod`):** Remove `_IUPCOCOA_TRACKINGAREA` from `canvas_view` and clear `_IUPCOCOA_TRACKINGAREA` and `_IUPCOCOA_CURSOR_DELEGATE` on unmap (prevents `EXC_BAD_ACCESS` on `IupReparent` / `IupDetachBox`).
2. **`iupcocoa_progressbar.m` (`cocoaProgressBarSetMarqueeAttrib`):** Allow dynamic runtime toggling via `setIndeterminate:YES/NO`, `startAnimation:`/`stopAnimation:`, and restoring `minValue`/`maxValue`/`doubleValue`.
3. **`iupcocoa_dialog.m` (`cocoaDialogLayoutUpdateMethod`):** When `RESIZE=YES`, preserve `_ONDE_EXPLICIT_MINSIZE` / `MINSIZE` / `MAXSIZE` across C-side `IupRefresh()` calls, recompute `max(explicitMin, child.naturalSize + decor)` when `SHRINK=NO`, grow `content_size` if below minimum, and call `cocoaDialogSetMinMax()`.
4. **`iupcocoa_canvas.m` + `iupcocoa_draw.m` (`_ONDE_TRANSPARENT`):** Clear the HiDPI `NSBitmapImageRep` via `CGContextClearRect` at `IupDrawBegin` when `_ONDE_TRANSPARENT` is set and composite with `NSCompositingOperationSourceOver` (see [gui-surface.md](gui-surface.md)).
5. **Cocoa `label` `TITLE` workaround (`lib/widgets.js`):** Guarded by `process.platform === "darwin"`, updating `TITLE` on a `label` MUST clear and re-apply cached `FONT`, `ALIGNMENT`, and `FGCOLOR`.

### 9.2 Phase 2 (Linux GTK) & Phase 3 (Windows Win32) Requirements

- **Linux (GTK3/GTK4):** Implement `_ONDE_TRANSPARENT` using `CAIRO_OPERATOR_CLEAR` + `CAIRO_OPERATOR_OVER` and verify `MINSIZE` persistence across `IupRefresh()`.
- **Windows (Win32):** Implement `gui_os_init()` with `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2` and ComCtl32 v6 activation context; implement `_ONDE_TRANSPARENT` via `DrawThemeParentBackground` / `WM_PRINTCLIENT`; verify DPI scaling for `RASTERSIZE`/`MINSIZE`.

---

## 10. Security & Permissions

- Under `onde --permission`, loading `@onde/gui-iup` MUST require `--allow-ffi` (for `ffi.dlopen`) and `--allow-fs-read` covering the plugin install directory (or `ONDE_GUI_LIB` target). Without `--allow-ffi`, loading MUST fail with `ERR_ACCESS_DENIED`.
- `resolveLibPath()` MUST NOT fall back to local paths when `onde:plugin` throws a permission or verification error.

---

## 11. Verification & Conformance

Conformance is enforced by `./packages/gui-iup/test/run.sh` (using `ONDE=target/release/onde`), which executes:

```sh
./packages/gui-iup/scripts/build.sh               # single-cdylib build, patches & symbol verification
./packages/gui-iup/scripts/pack.sh                # onde-plugin/1 .tar.zst staging & tuckbox pack
./packages/gui-iup/test/run.sh                    # full suite below:
#   packages/gui-iup/test/unit.test.js            # IupStoreAttribute UTF-8/long, enums, all widgets, auto MINSIZE, Symbol.dispose, Msg+closure dispatch
#   packages/gui-iup/test/declarative.test.js     # h/mount/app MVU, keyed reconciliation, factory, detachBox regression
#   packages/gui-iup/test/loop.test.js            # concurrent timers/fs/loop.wake, idle wake floor, dispatch latency
#   packages/gui-iup/test/css.test.js             # Onde-CSS-1 parser, var(), reactiveStyle (gui-surface.md)
#   packages/gui-iup/test/surface.test.js         # canvas, DrawContext, theme, surface (gui-surface.md)
#   packages/gui-iup/test/e2e-tuckbox.test.js     # tuckbox pack/add/verify/ls, CJS/ESM resolution, --permission gate
```
