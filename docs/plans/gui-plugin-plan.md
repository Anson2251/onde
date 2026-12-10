# Native GUI Plugin implementation plan (`@onde/gui-iup`, ADR-0017)

Implements [ADR-0017](../adr/0017-gui-plugin.md): a first-party `onde-plugin/1` GUI plugin shipping a
single combined native library (`libiup.a` + portable C shim + per-OS `onde:loop` wait backend),
a safe JavaScript widget/event API, `tuckbox plugin` packaging, headless tests, and updated
examples.

Requires **zero changes to `onde`'s Rust core**. Current implementation scope is **macOS first**
(Phase 1); Linux GTK (Phase 2, deferred while no Linux X11/GTK dev or CI environment is available)
and Windows Win32 (Phase 3, gated on `onde`'s Windows runtime port) are kept cleanly pluggable via
the OS-independent shim boundary and manifest-driven loader.

## 1. Execution order & directory layout

```text
WP1: Portable C shim + macOS Cocoa wait backend + single-cdylib build script
       │
       ▼
WP2: JavaScript binding core, unified dispatcher & Tier-1 widgets
       │
       ▼
WP3: tuckbox plugin packaging, headless & E2E tests, migrate examples/gui-counter
       │
       ▼
WP4: Documentation (docs/gui-plugin.md), README links & ADR-0017 acceptance
```

### Repository layout

Plugin source lives under `packages/gui-iup/` so it never collides with `<repo>/plugins/` (an
active `onde:plugin` install root per ADR-0012):

```text
packages/gui-iup/
├── .gitignore                 # ignores .build/, lib/libonde_gui.*, lib/onde_gui.dll
├── LICENSE                    # MPL-2.0 (plugin) + MIT notice (IUP / gen2brain/iup-go)
├── package.json               # name: "@onde/gui-iup", main: "index.js", version: "0.1.0"
├── index.js                   # public API re-exports & lifecycle entrypoints
├── lib/
│   ├── binding.js             # manifest-driven ffi.dlopen + safe IUP/shim declarations
│   ├── enums.js               # frozen branded enums (Align, Expand, Resize, ...)
│   ├── events.js              # unified single-dispatcher routing (Msg enums + closures)
│   └── widgets.js             # Element class, Proxy, canonical callbacks, Tier-1 widgets
├── shim/
│   ├── gui_shim.h             # ONDE_GUI_EXPORT macro, fixed-width ABI, GuiCallbackKind
│   ├── gui_shim.c             # OS-independent table, ring buffer, trampolines, gui_drain
│   └── gui_wait_cocoa.m       # macOS NSRunLoop + CFFileDescriptor blocking wait
├── scripts/
│   ├── build.sh               # fetch pinned iup-go, build static libiup.a, link libonde_gui.dylib
│   └── pack.sh                # stage onde.plugin.json + JS + cdylib -> dist/plugins/*.tar.zst
└── test/
    ├── run.sh                 # headless & packaging test runner
    ├── unit.test.js           # attributes, enums, widgets, Msg + closure dispatch, teardown
    ├── loop.test.js           # concurrent onde timers/fs/http + budget drain + latency sanity
    └── e2e-tuckbox.test.js    # pack -> tuckbox plugin add -> verify -> require("onde:plugin/...")
```

---

## 2. Work packages

### WP1 — Portable C shim, macOS Cocoa wait backend & single-`cdylib` build

Goal: produce a single combined shared library (`lib/libonde_gui.dylib` on macOS) containing
statically linked IUP 4.1.0 + `gui_shim.c` + `gui_wait_cocoa.m`, with an OS-independent
LLP64/MSVC-ready C ABI so Linux (`gui_wait_gtk.c`) and Windows (`gui_wait_win32.c`) plug in cleanly
later.

#### 1.1 `shim/gui_shim.h` (public C ABI)

- Define `ONDE_GUI_EXPORT` (`__declspec(dllexport)` on `_WIN32`,
  `__attribute__((visibility("default")))` on Unix).
- Use strictly fixed-width integer types (`int32_t`, `uint32_t`, `int64_t`, `size_t`, `uintptr_t`,
  `void*`)—zero uses of `long`.
- Callback kind enum (`GuiCallbackKind`) to eliminate signature ambiguity across IUP classes whose
  `"ACTION"` callbacks have different C arities:
  - `GUI_CB_VOID = 0` — `int (Ihandle*)` (`ACTION` on Button/Item, `ACTION_CB` on Timer,
    `VALUECHANGED_CB` on Text/Toggle/List/Val/Tabs)
  - `GUI_CB_CLOSE = 1` — `int (Ihandle*)` (`CLOSE_CB` on Dialog; returns `IUP_IGNORE` so JS owns
    hide/destroy and close-veto during `drain`)
  - `GUI_CB_INT = 2` — `int (Ihandle*, int)` (`ACTION` on Toggle, `K_ANY` key event)
  - `GUI_CB_INT2 = 3` — `int (Ihandle*, int, int)` (`RESIZE_CB` on Dialog)
  - `GUI_CB_LIST_ACTION = 4` — `int (Ihandle*, char*, int, int)` (`ACTION` on List; captures
    `item` and `state` into `arg_i1` / `arg_i2`)
- Exported functions:
  - `ONDE_GUI_EXPORT int32_t gui_open(void);` (calls `gui_os_init()`, `IupOpen(NULL, NULL)`, and
    sets `UTF8MODE="YES"` + `UTF8MODE_FILE="YES"`)
  - `ONDE_GUI_EXPORT void gui_close(void);` (clears registry/queue, calls `IupClose()`, resets
    state)
  - `ONDE_GUI_EXPORT void gui_dispatch(GuiDispatch fn);` where
    `typedef void (*GuiDispatch)(void* target, const char* callback, int32_t msg, int32_t arg1, int32_t arg2);`
  - `ONDE_GUI_EXPORT int32_t gui_on(void* element, const char* callback, int32_t kind, int32_t msg);`
  - `ONDE_GUI_EXPORT void gui_off(void* element, const char* callback);`
  - `ONDE_GUI_EXPORT void gui_forget(void* element);`
  - `ONDE_GUI_EXPORT int32_t gui_wait_until(int32_t ms, uintptr_t waker, uintptr_t signal);`
  - `ONDE_GUI_EXPORT int32_t gui_drain(int32_t budget);` (delivers up to `budget` entries, returns
    remaining queued count; if `remaining > 0`, signals waker so the next loop turn drains)
  - `ONDE_GUI_EXPORT int32_t gui_queue_count(void);`
  - Diagnostics: `gui_latency()`, `gui_latency_reset()`, `gui_wait_count()`, `gui_wait_reset()`
    (returning `int64_t` counts, not `long`).
- Internal OS hooks implemented by `gui_wait_<os>`:
  - `void gui_os_init(void);` (no-op on Cocoa/GTK; DPI v2 + ComCtl32 v6 activation context on
    Windows)
  - `void gui_os_signal_waker(uintptr_t signal);` (`write(fd, &b, 1)` on Unix; `SetEvent` on
    Windows)
  - `double gui_os_now_ms(void);` (`clock_gettime(CLOCK_MONOTONIC)` on Unix;
    `QueryPerformanceCounter` on Windows)

#### 1.2 `shim/gui_shim.c`

- **Growable registration table:** heap-allocated `GuiEntry*` (initial capacity 128, doubles via
  `realloc`), keyed by `(Ihandle* element, const char* callback)`. Updating an existing pair
  overwrites `msg`/`kind` in place; `gui_off` / `gui_forget` compact entries; `gui_close` frees the
  table cleanly.
- **Ring buffer for pending events:** circular queue (capacity 512) avoiding `memmove` on every
  dequeue. On overflow, advances head (drops oldest) so recent user input is preserved.
- **Zero JS re-entrancy:** every trampoline only looks up `(ih, cb)`, enqueues a `GuiPending`
  entry, signals the waker via `gui_os_signal_waker`, and returns immediately (`IUP_IGNORE` for
  `CLOSE_CB`, `IUP_DEFAULT` for all others).
- **Budget-aware `gui_drain(int32_t budget)`:** if `budget <= 0`, defaults to 32. Dequeues up to
  `budget` entries, records dispatch latency, and invokes `g_dispatch(target, callback, msg, arg1,
  arg2)`. If entries remain after `budget`, calls `gui_os_signal_waker` and returns the remaining
  count.

#### 1.3 `shim/gui_wait_cocoa.m` (macOS)

- Ported from `examples/gui-counter/plugin/shim/gui_wait.m` with `uintptr_t` waker/signal types,
  implementing `gui_os_init`, `gui_os_signal_waker`, `gui_os_now_ms`, and `gui_wait_until`.
- Preserves all proven invariants:
  - `CFFileDescriptor` re-armed in both callback and `gui_wait_until` entry.
  - Pre-sleep `IupFlush()` + early return if queue non-empty.
  - `[[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:deadline]` (so `NSTimer`s
    fire on time).
  - Post-sleep `IupFlush()`.
  - Never reads from `waker` (runtime drains the pipe).

#### 1.4 `scripts/build.sh`

- Fetches `gen2brain/iup-go` at pinned commit `f510b348f2669f2589b21b229508dd52f2a8072f` (overridable
  via `IUP_COMMIT` / `IUP_SRC`) into `packages/gui-iup/.build/iup-go`.
- Builds static `libiup.a` with `-DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON
  -DCMAKE_BUILD_TYPE=Release`:
  - macOS (`Darwin`): `-DIUP_BACKEND=cocoa` (with optional `ARCHS` for universal or single-arch
    builds), links into `lib/libonde_gui.dylib` with `-Wl,-force_load,"$build/libiup.a" -framework
    Cocoa -framework CoreFoundation -framework QuartzCore -framework ImageIO -install_name
    @rpath/libonde_gui.dylib`.
  - Non-Darwin hosts exit with a clear message pointing to Phase 2 (Linux GTK) / Phase 3 (Windows
    Win32) in ADR-0017.
- Verifies exported symbols (`nm -gU`) include both `gui_open`/`gui_wait_until` and core `Iup*`
  symbols, and prints final artifact size.

**WP1 Verification:**
- `./packages/gui-iup/scripts/build.sh` succeeds on macOS arm64.
- `otool -L packages/gui-iup/lib/libonde_gui.dylib` shows only Apple system frameworks/libraries.
- Smoke `onde -e` script opens `libonde_gui.dylib`, calls `gui_open()` / `IupVersion()` /
  `gui_close()` cleanly.

---

### WP2 — JavaScript binding core, unified dispatcher & Tier-1 widgets

Goal: build the ergonomic, FFI-safe JavaScript layer over `libonde_gui`.

#### 2.1 `lib/binding.js`

- **Manifest-driven library resolution:**
  1. If `process.env.ONDE_GUI_LIB` is set, use it.
  2. Otherwise resolve via `onde:plugin.resolve("@onde/gui-iup")` +
     `onde:plugin.manifest("@onde/gui-iup").artifacts.native.dylib` (falling back cleanly to local
     `lib/libonde_gui.<ext>` only if running directly from repo source without `onde:plugin`
     installation, e.g., during unit tests).
- **Single `ffi.dlopen` table** binding:
  - Shim symbols: `gui_open`, `gui_close`, `gui_dispatch`, `gui_on`, `gui_off`, `gui_forget`,
    `gui_wait_until` (`[ffi.i32, ffi.usize, ffi.usize] -> ffi.i32`), `gui_drain` (`[ffi.i32] ->
    ffi.i32`), `gui_queue_count`, diagnostics.
  - Safe IUP symbols: `IupVersion`, `IupStoreAttribute` (**never** `IupSetAttribute`),
    `IupGetAttribute`, `IupSetAttributeHandle`, `IupGetAttributeHandle`, `IupShow`, `IupShowXY`,
    `IupPopup`, `IupHide`, `IupDestroy`, `IupAppend`, `IupDetach`, `IupRefresh`, `IupRefreshChildren`,
    plus Tier-1 constructors (`IupDialog`, `IupVbox`, `IupHbox`, `IupGridBox`, `IupFrame`,
    `IupScrollBox`, `IupTabs`, `IupSplit`, `IupFill`, `IupSpace`, `IupLabel`, `IupButton`,
    `IupText`, `IupToggle`, `IupList`, `IupProgressBar`, `IupVal`, `IupLabel` separator /
    `IupMenu`, `IupSubmenu`, `IupItem`, `IupSeparator`, `IupFileDlg`, `IupMessageDlg`, `IupTimer`).
- **Explicit `unload()` / `close()` discipline:** keeps `lib` handle so clean teardown is possible.

#### 2.2 `lib/enums.js`

- `makeEnum(name, variants)` returning frozen branded objects (`Symbol("onde.gui.enum")`).
- Standard enums:
  - `Align` (`Left`, `Center`, `Right`)
  - `Expand` (`No`, `Yes`, `Horizontal`, `Vertical`, `HorizontalFree`, `VerticalFree`)
  - `Resize` (`No`, `Yes`)
  - `Orientation` (`Horizontal`, `Vertical`)
  - `DialogType` (`Open`, `Save`, `Dir`)
  - `MessageType` (`Information`, `Error`, `Warning`, `Question`)
  - `MessageButtons` (`Ok`, `OkCancel`, `RetryCancel`, `YesNo`, `YesNoCancel`)
- `encodeAttribute(attr, value)` and `decodeAttribute(attr, raw)` with strict `TypeError` on
  unknown enum values or mismatched enum kinds.

#### 2.3 `lib/events.js`

- **Single `ffi.Callback` dispatcher** for the entire process (`state.dispatchCallback`).
- **Two ID ranges sharing the same C queue:**
  - Positive integers (`>= 1`): user-defined `gui.enum(...)` message variants routed to
    `gui.dispatch((msg, ev) => ...)`.
  - Negative integers (`-1`, `-2`, ...): auto-minted internal IDs for inline JS closures
    (`onClick: (ev) => ...`), stored in `state.closures: Map<number, Function>` and tracked per
    element (`el.closureIds: Map<string, number>`) for deterministic cleanup on `off()` /
    `destroy()`.
- **Canonical callback table per widget class:**
  - Maps friendly event names (`click`, `change`, `close`, `key`, `resize`, `tick`, `select`) to
    `{ iupName, kind }` (matching `GuiCallbackKind` in `gui_shim.h`).
  - Throws `TypeError` for unsupported event names on a given widget class (preventing silent dead
    callbacks).
- **Event payload object `ev`:** `{ target, callback, arg1, arg2 }` (plus convenience getters like
  `ev.checked` for toggle, `ev.index`/`ev.selected` for list, `ev.key` for `K_ANY`,
  `ev.width`/`ev.height` for `RESIZE_CB`).
- **Safe close-veto semantics:** because `CLOSE_CB` returns `IUP_IGNORE` in C, when `CLOSE_CB`
  drains in JS:
  - Call the dialog's registered `onClose` handler (closure or `gui.dispatch`).
  - If the handler returns `false` or `gui.constants.IUP_IGNORE`, keep the dialog open.
  - Otherwise destroy the dialog; if `state.dialogs.size === 0` and `quitOnLastWindow` is enabled,
    schedule `gui.quit(0)`.

#### 2.4 `lib/widgets.js` & `index.js`

- **`Element` class + `Proxy`:**
  - `.get(attr)` / `.set(attr, val)` / `.on(event, handlerOrMsg)` / `.off(event)` / `.append(child)`
    / `.detach()` / `.refresh()` / `.show()` / `.hide()` / `.destroy()`.
  - Scoped Cocoa workaround (`if (process.platform === "darwin")`) re-applying saved `FONT` and
    `ALIGNMENT` after `TITLE` updates.
  - Proxy forwards common properties (`title`, `text`, `value`, `visible`, `active`, `size`,
    `font`, `expand`, `align`, `checked`, `on*`).
- **Tier-1 widget constructors** (all calling `open()` lazily on first widget):
  - Layout: `dialog`, `vbox`, `hbox`, `grid`, `frame`, `scroll`, `tabs`, `split`, `fill`, `space`
  - Controls: `label`, `button`, `text`, `toggle`, `list`, `progress`, `slider`, `separator`
  - Menus & modal dialogs: `menu`, `submenu`, `item`, `fileDialog`, `messageDialog`
  - Non-visual: `timer`
- **Lifecycle (`index.js`):**
  - `open()`, `version()`, `show(el)`, `popup(el)`, `close()`, `dispatch(fn)`, `enum(name, map)`
  - `run({ quitOnLastWindow = true, handleSignals = true } = {}) -> Promise<number>`:
    - Registers one `onde:loop` blocking source:
      ```js
      loop.register({
          wait: (ms, waker, signal) => lib.symbols.gui_wait_until(ms, BigInt(waker), BigInt(signal)) !== 0,
          drain: (budget) => { lib.symbols.gui_drain(budget); },
      });
      ```
    - Attaches `SIGINT`/`SIGTERM` handlers when `handleSignals` is true and detaches them on
      `quit()`.
  - `quit(code = 0)`: defers via `setImmediate` if called while `state.inDispatch`, unregisters
    loop source, destroys remaining dialogs, closes single `ffi.Callback`, calls `gui_close()`,
    resolves `run()` promise.

**WP2 Verification:**
- All Tier-1 widget constructors instantiate and round-trip attributes cleanly.
- `oxlint` and `oxfmt --check` pass on `packages/gui-iup/`.

---

### WP3 — Packaging (`tuckbox plugin`), automated test suite & examples

Goal: verify the complete `tuckbox plugin` workflow end-to-end and upgrade `examples/gui-counter`.

#### 3.1 `scripts/pack.sh`

- Detects host SDK target tuple (`aarch64-apple-darwin`, `x86_64-apple-darwin`,
  `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`).
- Verifies `lib/libonde_gui.<ext>` exists (or invokes `build.sh` with `--build`).
- Stages a clean temporary directory containing:
  - generated `onde.plugin.json` (`format: "onde-plugin/1"`, `name: "@onde/gui-iup"`,
    `version`, `target`, `engines: { onde: ">=0.1.0" }`, `artifacts: { native: { dylib:
    "lib/libonde_gui.<ext>" } }`)
  - `package.json`, `LICENSE`, `index.js`, `lib/*.js`, `lib/libonde_gui.<ext>`
- Invokes `tuckbox plugin pack <staged> --out dist/plugins/onde-gui-iup-<version>-<target>.tar.zst`.

#### 3.2 Automated test suite (`packages/gui-iup/test/`)

1. **`unit.test.js` (headless-safe):**
   - `IupStoreAttribute` round-trip with ASCII, multi-byte UTF-8 (emoji, CJK), long (>4 KB)
     strings, and `null` reset (proving no dangling pointers).
   - Typed enum enforcement (`TypeError` on bare string or mismatched enum kind) and invalid
     callback rejection (`TypeError`).
   - Instantiation & attribute verification across all Tier-1 widgets (containers, controls, menus,
     file/message dialogs).
   - Both Elm-style `Msg` enum dispatch and inline JS closure dispatch triggered deterministically
     by `gui.timer(20, ...)` — asserting identical non-re-entrant drain execution, `off()` removal,
     `destroy()` cleanup, and `quit()` called from inside a handler.
   - `CLOSE_CB` veto test (returning `false` keeps dialog open; returning `true`/`undefined` closes
     and triggers `quitOnLastWindow`).
2. **`loop.test.js` (loop integration & latency):**
   - Concurrent `setTimeout`, `fs.promises.readFile`, and `onde:loop.wake()` wake a blocked
     `gui.run()` promptly (elapsed within tolerance, no starvation).
   - Event burst > `budget` (32) drains cleanly across turns without losing events or hanging.
   - Idle wakeup check: 1 s idle window stays at startup-floor wakes (no polling timer).
3. **`e2e-tuckbox.test.js` (full M12 plugin flow):**
   - Packs `@onde/gui-iup` via `scripts/pack.sh`.
   - In a temp project: `tuckbox plugin add <archive>` → `tuckbox plugin verify` → `tuckbox plugin
     ls`.
   - Runs an `onde` app calling `require("onde:plugin/@onde/gui-iup")` (both CJS and ESM `import`),
     verifying `onde:plugin.manifest("@onde/gui-iup")` matches and timer-driven `gui.run()` exits
     `0`.
   - Runs under `onde --permission --allow-read=...` without `--allow-ffi` → asserts
     `ERR_ACCESS_DENIED`; reruns with `--allow-ffi` → asserts exit `0`.

#### 3.3 Migrate `examples/gui-counter`

- Update `examples/gui-counter/app.js` to import `require("onde:plugin/@onde/gui-iup")` (with a
  clear README showing `tuckbox plugin add` from the packed archive, or `ONDE_PLUGIN_PATH`).
- Add a second small example (or tab/mode) exercising inline closure sugar + `text`/`toggle`/
  `slider` Tier-1 controls.
- Keep `examples/gui-counter/bench` working against `@onde/gui-iup`'s diagnostics API so idle CPU
  and dispatch latency remain measurable.

**WP3 Verification:**
- `./packages/gui-iup/test/run.sh` passes end-to-end on macOS with `target/release/onde`.
- `examples/gui-counter/app.js` runs cleanly via `onde:plugin/@onde/gui-iup`.
- Existing workspace suites (`./test/plugins/run.sh`, `./test/perm/run.sh`, `make lint`,
  `cargo deny check licenses`) remain green.

---

### WP4 — Documentation, README links & ADR-0017 acceptance

1. **Documentation (`docs/gui-plugin.md`):**
   - Write `docs/gui-plugin.md` covering installation (`tuckbox plugin add`), quickstart (both
     Elm-style `Msg` and inline closure styles), Tier-1 widget reference, typed enums, event-loop
     behavior, building from source on macOS, and platform status/roadmap (macOS ready; Linux GTK
     and Windows Win32 deferred with their shim/waker contracts documented).
2. **Discovery & ADR acceptance:**
   - Link `docs/gui-plugin.md` from `README.md` and `docs/onde/README.md`.
   - Update `docs/adr/0017-gui-plugin.md` status from `proposed` to `accepted` once macOS build,
     packaging, headless tests, and `examples/gui-counter` migration pass.

---

## 3. Risks & Verification Gates

| Gate | Requirement before advancing |
| --- | --- |
| After WP1 | Single `libonde_gui.dylib` builds cleanly with zero non-system deps; `Iup*` + `gui_*` symbols exported; `gui_open()` / `gui_close()` smoke test passes |
| After WP2 | All Tier-1 widgets instantiate; `IupStoreAttribute`-only invariant verified; both `Msg` and closure events route through the single `ffi.Callback` dispatcher |
| After WP3 | `packages/gui-iup/test/run.sh` passes (unit, loop, `tuckbox plugin` E2E, permission gate); `examples/gui-counter` runs via `onde:plugin/@onde/gui-iup`; `make lint` clean |
| After WP4 | `docs/gui-plugin.md` complete; linked from `README.md` and `docs/onde/README.md`; ADR-0017 marked `accepted` |

## 4. Out of Scope (Tracked for Follow-up)

- **Linux Phase 2 (`libonde_gui.so` / `gui_wait_gtk.c`):** deferred until a Linux X11/GTK
  development or CI environment is available. The OS-independent shim boundary (`gui_shim.c`) and
  `GMainContext` + `poll` design in ADR-0017 §3.3 keep Linux a drop-in single-file backend.
- **Windows Phase 3 (`onde_gui.dll` / `gui_wait_win32.c`):** gated on `onde`'s Windows port
  (`ln-io`, `ln-sched` Win32 Event `HANDLE` waker, `libffi` Windows build). All C ABI and manifest
  conventions needed for a drop-in Windows build are enforced from WP1 onward.
- **Custom 2D/OpenGL/WebGPU canvas widgets** (`IupCanvas` / `IupGLCanvas`): deferred to a separate
  optional extension so `@onde/gui-iup` stays lightweight with zero GL dependencies.
- **Remote plugin registry / automatic downloads:** handled independently under future `tuckbox`
  catalog work.
- **macOS Developer ID notarization & `ondec --gui` bundling:** handled as part of release
  engineering once official binaries are published.

---

## 5. Implementation Notes & Backend Quirks Fixed

Recorded from Phase 1 implementation and interactive end-to-end testing on macOS (`examples/gui-todo`),
with each fix tagged by whether it applies universally across all IUP backends or only to Cocoa:

### Universal (Cocoa, GTK, and Win32)

1. **Auto-enforced minimum window size (`MINSIZE`):**
   - Cocoa (`iupcocoa_dialog.m`), GTK (`iupgtk_dialog.c`), and Win32 (`iupwin_dialog.c`) all default
     `MINSIZE` to `"1x1"`, letting users shrink dialogs past their widgets.
   - `applyAutoMinSize()` in `lib/widgets.js` computes `child.NATURALSIZE + (RASTERSIZE - CLIENTSIZE)`
     after `show()`, `showXY()`, `refresh()`, and declarative dialog updates, taking `max()` with any
     explicit `minSize` unless `shrink: true` is set. If the current `RASTERSIZE` is smaller than the
     computed minimum, it also immediately resizes the window up to `max(raster, min)` (then clears
     `USERSIZE` and re-applies `MINSIZE`) so the dialog never opens clipped until the first resize drag.
2. **Clear `USERSIZE` after `IupShow()` / `IupShowXY()`:**
   - In shared IUP core (`iup_layout.c`), setting an initial `size` (`RASTERSIZE`) on a dialog also
     populates `USERSIZE`, which freezes the inner container's minimum layout size at the initial window
     size. Dragging smaller than the initial size then clips rightmost/bottommost widgets even when
     `MINSIZE` is smaller.
   - Clearing `IupStoreAttribute(dlg, "USERSIZE", null)` immediately after `IupShow` / `IupShowXY`
     preserves the initial window size while letting the child tree reflow cleanly down to `MINSIZE`.
3. **Non-inheritable box `margin` / `gap` (`NMARGIN` / `NGAP`):**
   - In shared `iup_box.c`, `MARGIN` and `GAP` inherit into every nested `vbox`/`hbox`/`grid`, causing
     double padding on inner rows. Mapping `margin` → `NMARGIN` and `gap` → `NGAP` on box containers
     keeps spacing scoped to the box it was set on.
4. **Unified point/pixel sizing (`size` → `RASTERSIZE`):**
   - IUP's `SIZE` attribute uses character units (`1/4 charW × 1/8 charH`, ~1.75×–2× pixels on macOS),
     whereas `RASTERSIZE`, `MINSIZE`, and `MAXSIZE` use pixels/points on every backend. Mapping `size`
     to `RASTERSIZE` keeps `size`, `minSize`, and `maxSize` in one consistent unit (`el.set("SIZE", ...)`
     remains available as the raw escape hatch).
5. **Recompute layout on declarative dialog updates (`refreshContainer`):**
   - Changing a label/button `TITLE` does not update the enclosing container's `NATURALSIZE` until
     `IupRefresh(dlg)` runs. `patchNode` calls `refreshContainer()` on dialog updates so `MINSIZE`
     expands immediately when dynamic text grows.
6. **`CLOSE_CB` teardown inside FFI callback frame (`lib/events.js`):**
   - Closing the last window triggers `quit(0)` from inside `handleDispatchedEvent`, while the single
     `ffi.Callback` dispatcher trampoline is still on the stack. Keeping `state.inDispatch = true`
     across the `CLOSE_CB` branch ensures `quit(0)` always defers `dispatchCallback.close()` via
     `setImmediate` instead of throwing `ERR_FFI_LIVE_REFERENCES`.
7. **Controlled `text` value guard (`lib/widgets.js`):**
   - Writing `VALUE` to `IupText` resets the caret; `setTypedProperty` skips redundant writes when
     `getAttribute(el, "VALUE") === nextStr`.
8. **Static archive build without LTO bitcode (`scripts/build.sh`):**
   - IUP's `CMakeLists.txt` enables `CMAKE_INTERPROCEDURAL_OPTIMIZATION_RELEASE` unconditionally,
     producing LTO bitcode in `libiup.a` that crashes AppleClang's `-Wl,-force_load` linker pass.
     Building with `-DCMAKE_BUILD_TYPE=RelWithDebInfo` followed by `strip -x` on `libonde_gui.dylib`
     produces a clean `-O2` single-file dylib (~1.5 MB).
9. **Internal bar/handle child offset (`INTERNAL_CHILD_OFFSET` in `lib/declarative.js`):**
   - In shared IUP core, `IupExpander`, `IupSbox`, `IupDetachBox`, and `IupSplit` prepend an
     internal bar/handle widget at child index `0` (`ih->firstchild`) before user children.
   - `patchChildren()` offsets native `IupGetChild` / `IupInsert` indices by `1` for those
     containers so declarative re-renders never insert user children ahead of IUP's internal bar.
10. **Floating `detachBox` preservation during MVU reconciliation (`lib/declarative.js`):**
    - Detaching an `IupDetachBox` calls `IupReparent(ih, new_parent, NULL)` into a floating dialog.
      `patchChildren()` checks `IupGetParent(childHandle)` and skips re-inserting a `detachBox`
      whose current parent differs from its original container, allowing MVU updates to patch the
      floating subtree in place until it restores (`restoreWhenClosed` / `RESTORE`).
11. **Universal transparent canvas compositing (`_ONDE_TRANSPARENT` for `canvas` & `surface`, ADR-0018):**
    - `canvas({ transparent: true })` (always enabled on `surface`) sets `_ONDE_TRANSPARENT="YES"`
      so rounded corners, pills, and alpha fills composite cleanly over parent cards (`IupFrame`),
      `IupTabs` panes, `IupBackgroundBox`, and `IupDialog` instead of painting `DLGBGCOLOR`:
      - **macOS (Cocoa, implemented in `scripts/build.sh`):** `iupdrvDrawCreateCanvas` clears the
        HiDPI `NSBitmapImageRep` via `CGContextClearRect`, and `iupcocoaCanvasDrawBuffer` uses
        `NSCompositingOperationSourceOver`.
      - **Linux (GTK3/GTK4, Phase 2):** clear the Cairo offscreen surface with `CAIRO_OPERATOR_CLEAR`
        when `_ONDE_TRANSPARENT` is set and composite with `CAIRO_OPERATOR_OVER`.
      - **Windows (Win32/WDL, Phase 3):** paint the parent's visual background into the backing DC
        via `DrawThemeParentBackground` / `WM_PRINTCLIENT` when `_ONDE_TRANSPARENT` is set.
12. **Non-varargs container creation (`lib/binding.js` & `lib/widgets.js`):**
    - `IupVbox`, `IupHbox`, `IupGridBox`, `IupZbox`, `IupMultiBox`, `IupCbox`, `IupTabs`, and
      `IupMenu` are created empty via `ctor(null)` followed by `IupAppend(container, child)` instead
      of variadic FFI calls, preventing `onde:ffi`'s 4-shape varargs cache limit
      (`ERR_FFI_SHAPE_LIMIT`) in multi-screen apps.

### Cocoa-specific (macOS)

1. **Preserving `MINSIZE` / `MAXSIZE` and live auto-min-size across `IupRefresh()` (`iupcocoa_dialog.m`, patched in `scripts/build.sh`):**
   - `cocoaDialogLayoutUpdateMethod` (`iupcocoa_dialog.m`) reset `[the_window setContentMinSize:1x1]`
     and `contentMaxSize` on every `IupRefresh()` and only restored them when `RESIZE=NO`. Whenever
     a C-side widget like `IupSbox` or `IupExpander` called `IupRefresh()` internally (without a JS
     re-render), `contentMinSize` was wiped back to `1x1` and ignored the resized child's natural size.
   - `scripts/build.sh` patches `cocoaDialogLayoutUpdateMethod` so when `RESIZE=YES`, it recomputes
     `max(_ONDE_EXPLICIT_MINSIZE, child->naturalSize + decor)` (when `SHRINK=NO`), updates `MINSIZE`
     and `contentSize` if needed, and calls `cocoaDialogSetMinMax()`. `applyAutoMinSize()` in
     `lib/widgets.js` keeps `_ONDE_EXPLICIT_MINSIZE` in sync for both Cocoa and future GTK/Win32
     backends.
2. **Label `FONT` / `ALIGNMENT` reset on `TITLE` updates:**
   - IUP's Cocoa label driver drops attributed-string styling on `TITLE` writes; `setAttribute` caches
     and re-applies `FONT`/`ALIGNMENT` behind `if (process.platform === "darwin")`.
3. **Dangling `NSTrackingArea` on canvas unmap/remap (`iupcocoa_canvas.m`, patched in `scripts/build.sh`):**
   - Upstream `cocoaCanvasUnMapMethod` released the `NSView` (freeing its `NSTrackingArea`) without
     clearing `_IUPCOCOA_TRACKINGAREA` / `_IUPCOCOA_CURSOR_DELEGATE`. Any unmap + remap of a canvas
     with `CURSOR` set (such as `IupDetachBox`'s internal grip canvas during `IupReparent`) crashed
     in `iupdrvBaseSetCursorAttrib` → `removeTrackingArea:` with `EXC_BAD_ACCESS`.
   - `scripts/build.sh` applies an idempotent patch to `cocoaCanvasUnMapMethod` to remove the
     tracking area from `canvas_view` and clear both attributes on unmap. Covered by the
     `DETACH` → MVU update → `RESTORE` → MVU update regression test in `test/declarative.test.js`.
4. **Runtime `MARQUEE` toggling on `IupProgressBar` (`iupcocoa_progressbar.m`, patched in `scripts/build.sh`):**
   - Upstream `cocoaProgressBarSetMarqueeAttrib` returned `0` immediately unless `MARQUEE=YES` was
     set before `IupMap`, so toggling `marquee` at runtime did nothing.
   - `scripts/build.sh` patches `cocoaProgressBarSetMarqueeAttrib` to call `setIndeterminate:YES/NO`
     and `startAnimation:`/`stopAnimation:` dynamically (restoring `doubleValue` when returning to
     determinate mode).

### Notes for Phase 2 (Linux) & Phase 3 (Windows)

- **Win32 DPI scaling (`RASTERSIZE` / `MINSIZE`):** On macOS Cocoa, `NSWindow` coordinates are
  DPI-independent logical points; on Win32 with Per-Monitor DPI v2 enabled, verify whether IUP's Win32
  driver scales `RASTERSIZE`/`MINSIZE` automatically or whether `applyAutoMinSize()` / `size` needs a
  DPI scale factor when Phase 3 lands.
- **Declarative + Factory + Bare Plugin Resolution:** `lib/declarative.js` (`h`, `mount`, `app`),
  `lib/factory.js` (`factory`), `index.d.ts`, `examples/gui-todo/`, `docs/gui-guide.md`, and bare/scoped
  plugin fallback (`require("gui-iup")` / `require("@onde/gui-iup")` with `ERR_AMBIGUOUS_PLUGIN` in
  `crates/ln-modules`) are all complete and cross-platform.

