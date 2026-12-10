# ADR-0017: Native GUI Plugin (`@onde/gui-iup`)

- Status: **accepted (2026-12-09)**.
- Date: 2026-12-09
- Related: [0010 FFI](0010-ffi-dlopen.md),
  [0011 permissions](0011-permissions.md),
  [0012 plugins](0012-plugins.md),
  [0014 loop sources](0014-loop-sources.md),
  [iup-gui-plugin research](../research/iup-gui-plugin.md),
  [gui-plugin-plan](../plans/gui-plugin-plan.md),
  [gui-plugin guide](../reference/gui/plugin.md),
  [plugins-plan](../plans/plugins-plan.md)

## 1. Context

`onde` now has all three runtime primitives needed to host a native desktop GUI outside the core
binary:

1. **`onde:ffi` (ADR-0010):** synchronous `dlopen` calls and same-thread `libffi` callbacks on the
   main isolate thread.
2. **`onde:loop` (ADR-0014):** a blocking loop-source seam (`wait(ms, waker, signal)` + `drain(budget)`)
   that lets a foreign run loop own the thread's sleep while timers, sockets, and filesystem I/O
   wake it immediately.
3. **`onde:plugin` and `tuckbox plugin` (ADR-0012):** target-tagged `.tar.zst` plugin archives,
   lockfile-verified installation, and `onde:plugin/<id>` module resolution with zero host ABI.

A working macOS prototype in [examples/gui-counter](../../examples/gui-counter/README.md) and the
research in [iup-gui-plugin.md](../research/iup-gui-plugin.md) established that **IUP 4.1.0** from
[gen2brain/iup-go](https://github.com/gen2brain/iup-go) (MIT) drives native AppKit widgets on macOS
with zero non-system library dependencies, zero IUP source patches, startup-floor idle CPU (no
polling timer), and ≤ 1.0 ms worst-case event dispatch latency.

However, the prototype is intentionally minimal and carries several shortcuts that are not suitable
for a real cross-platform plugin:

- It ships two separate dylibs (`libiup.4.dylib` and `libgui.dylib`) coupled by `@rpath` and loaded
  via hardcoded `__dirname` paths rather than `onde:plugin`.
- It supports only macOS (`gui_wait.m`) and six widgets (`dialog`, `label`, `button`, `vbox`,
  `hbox`, `timer`).
- Its C shim (`gui_shim.c`) uses fixed-size static arrays (512 entries), Unix-only `write()` and
  `long` types, and zero-argument callback trampolines.
- JS closure handlers bypass the C shim (creating one `ffi.Callback` per widget and running
  re-entrantly inside `IupFlush`), whereas message-enum handlers queue safely through `gui_drain`.

This ADR defines the architecture, packaging, native ABI, event-loop integration, JavaScript API,
and cross-platform contract (macOS first, with Linux and Windows readiness baked in) for the
first-party GUI plugin **`@onde/gui-iup`**.

## 2. Options Considered

| # | Shape | What it buys | What it costs |
| --- | --- | --- | --- |
| A | **First-party plugin `@onde/gui-iup` as a single combined `cdylib`** (static `libiup.a` + `gui_shim` + per-OS `gui_wait`) loaded via `onde:plugin` + `onde:ffi` + `onde:loop` | Zero core binary bloat; matches ADR-0012's single `artifacts.native.dylib` schema; eliminates `@rpath` / duplicate-image bugs; single file to sign; independently versioned; native OS widgets and accessibility | Requires per-target prebuilt `.tar.zst` artifacts and a small C/ObjC shim per OS backend |
| B | Two separate dylibs (`libiup` + `libgui` shim), as in `examples/gui-counter` | Reuses an unmodified shared `libiup` directly | Violates ADR-0012's single-dylib manifest field; fragile `@rpath` / two-image global state bugs; doubles signing and packaging surface |
| C | Built-in `onde:gui` Cargo feature compiled into `onde` | Zero external install step; direct Rust access to `ln-sched` | Adds ~2.4 MB on macOS and system GTK link dependencies on Linux to the core runtime; couples toolkit releases to `onde` releases; undermines ADR-0012 |
| D | System webview (`wry`/`tao`) or Rust immediate-mode toolkit (`egui`/`Slint`) | HTML/CSS layout (webview) or uniform cross-OS look (egui/Slint) | WebKitGTK / WebView2 runtime weight (webview); non-native accessibility and look (egui/Slint); large Rust dependency graph |

## 3. Decision

**Adopt Option A: build `@onde/gui-iup` as a first-party `onde-plugin/1` plugin shipping a single
combined native library per target, driven through `onde:ffi`, `onde:loop`, and `onde:plugin`.**

### 3.1 Packaging and Native Artifact Layout

`@onde/gui-iup` is packaged as a standard `tuckbox plugin` archive (`onde-plugin/1`, `.tar.zst`)
and imported by applications via `require("onde:plugin/@onde/gui-iup")` or
`import gui from "onde:plugin/@onde/gui-iup"`.

Each target archive contains:

```text
@onde/gui-iup/
├── onde.plugin.json
├── package.json
├── index.js              # public JS API (CJS; ESM-compatible via default/named exports)
├── lib/
│   ├── binding.js        # FFI declarations & manifest-driven loader
│   ├── widgets.js        # widget constructors, attributes, typed enums
│   ├── events.js         # unified message & closure dispatcher
│   └── <native-lib>      # single combined cdylib for this target
└── LICENSE               # MPL-2.0 (plugin) + MIT notice (IUP)
```

**Single combined native library:** The build compiles `gen2brain/iup-go` (at a pinned commit of
IUP 4.1.0) as a **static library** (`BUILD_SHARED_LIBS=OFF` → `libiup.a` / `iup.lib`), then links
`libiup.a` together with `gui_shim.c` and the target's `gui_wait_*` unit into one shared library:

| Target family | Native artifact (`artifacts.native.dylib`) | IUP backend | System link dependencies |
| --- | --- | --- | --- |
| `aarch64-apple-darwin`, `x86_64-apple-darwin` | `lib/libonde_gui.dylib` | Cocoa | `Cocoa`, `CoreFoundation`, `QuartzCore`, `ImageIO` (all OS frameworks; zero third-party deps) |
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` *(future)* | `lib/libonde_gui.so` | GTK4 (fallback GTK3) | System GTK / GLib / GDK libraries |
| `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` *(future)* | `lib/onde_gui.dll` | Win32 | `user32`, `gdi32`, `comctl32`, `comdlg32`, `ole32`, `shell32`, dynamic UCRT (`/MD`) |

**Manifest-driven loading:** `lib/binding.js` resolves the native binary without hardcoding
platform filenames or `__dirname`:

1. Check optional `process.env.ONDE_GUI_LIB` (local development / CI override).
2. Otherwise call `onde:plugin.resolve("@onde/gui-iup")` and
   `onde:plugin.manifest("@onde/gui-iup").artifacts.native.dylib`, joining them with `node:path`.

This guarantees identical behavior in interpreted and compiled (`ondec`) runs and ensures Windows
(`onde_gui.dll` without a `lib` prefix) requires zero JS platform branching.

### 3.2 Native Shim (`gui_shim`) and Portable C ABI

The C shim is split cleanly into two files per build:

- **`shim/gui_shim.h` + `shim/gui_shim.c`** (100% OS-independent): callback trampoline table,
  pending event queue, single dispatcher callback, attribute/init wrappers, and diagnostics.
- **`shim/gui_wait_<os>.{m,c}`** (OS-specific): blocking wait loop, waker registration/signaling,
  monotonic clock, and any OS-specific startup hook (e.g., Windows DPI/visual styles).

#### C ABI portability rules (baked in from day 1)

1. **Explicit symbol export macro:** Every exported function in `gui_shim.h` (and forwarded IUP
   symbols as needed on MSVC) is annotated with `ONDE_GUI_EXPORT`:
   ```c
   #if defined(_WIN32)
   #  define ONDE_GUI_EXPORT __declspec(dllexport)
   #else
   #  define ONDE_GUI_EXPORT __attribute__((visibility("default")))
   #endif
   ```
   MSVC DLLs export nothing by default; adopting this macro immediately avoids ABI churn later.
2. **Fixed-width types only:** All exported shim signatures use `int32_t`, `uint32_t`, `int64_t`,
   `size_t`, `intptr_t`, and `void*`—never `long` (which is 64-bit on Unix LP64 and 32-bit on
   Windows LLP64).
3. **Opaque waker token:** `gui_wait_until(int32_t ms, intptr_t waker, intptr_t signal)` passes
   the `onde:loop` waker as `intptr_t` (`ffi.isize`), capable of holding a Unix file descriptor,
   `-1` ("no waker"), or a 64-bit Win32 `HANDLE`. Waker signaling is implemented by
   `gui_os_signal_waker(intptr_t signal)` inside `gui_wait_<os>`, keeping POSIX `<unistd.h>` out of
   `gui_shim.c`.
4. **UTF-8 initialization:** `gui_open()` calls `IupOpen(NULL, NULL)` and sets
   `IupSetGlobal("UTF8MODE", "YES")` and `IupSetGlobal("UTF8MODE_FILE", "YES")` so `onde:ffi`
   UTF-8 `cstring` values behave identically across macOS, Linux, and Windows.

#### Queue, table, and budget contracts

- **Growable widget registration table:** Unlike the prototype's fixed 512-entry array, the
  `(Ihandle*, callback_name) -> msg_id` registry grows dynamically (initial capacity 128, doubling on
  demand) so larger UIs never silently fail to register callbacks.
- **Bounded ring buffer with budget-aware drain:** `gui_drain(int32_t budget)` delivers at most
  `budget` queued events per `onde:loop` turn (honoring `onde:loop`'s default budget of 32 and
  keeping `onde` timers/I/O responsive under event bursts). If more events remain after `budget`,
  `gui_drain` returns the remaining count (or signals the waker) so the next turn drains them.
- **No JS re-entrancy:** Native IUP trampolines **never** invoke JavaScript. They capture event
  metadata into the C queue, call `gui_os_signal_waker()`, and return the appropriate IUP return
  code (`IUP_DEFAULT`, or `IUP_IGNORE` for `CLOSE_CB` when JS wants veto control—see §3.4).
- **Rich event payload in queue entries:** Each queued `GuiPending` record carries:
  - `Ihandle* target` (mapped back to the JS `Element` via `byHandle`)
  - `int32_t msg_id`
  - `char callback[32]`
  - `int32_t arg_i1`, `int32_t arg_i2` (e.g., toggle `state`, list `item`/`state`, key `c`, resize
    `width`/`height`)
  - optional short string/text flag where needed (for text/list value reads, JS reads the current
    attribute via `IupGetAttribute` on drain to avoid unbounded string copies in the queue).

### 3.3 Platform Event-Loop Integration (`onde:loop`)

`@onde/gui-iup` registers a single **blocking source** with `onde:loop.register({ wait, drain })`.
The JS layer does not inspect waker values or perform OS calls; it forwards directly to
`gui_wait_until(ms, waker, signal)` and `gui_drain(budget)`.

#### macOS (`shim/gui_wait_cocoa.m`)

Retains the proven ADR-0014 design with zero IUP patches:

1. Attach `waker` (`int` fd) once as a `CFFileDescriptor` source on `CFRunLoopGetCurrent()` in
   `kCFRunLoopDefaultMode` (re-arming `CFFileDescriptorEnableCallBacks` both inside the callback
   and at the top of every `gui_wait_until` call).
2. Call `IupFlush()` before sleeping so clicks that arrived during a JS turn are not stranded in
   `NSApp`'s queue; if the shim queue is non-empty, return `1` immediately.
3. Sleep in `[[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:deadline]`
   (using `NSRunLoop`, not `CFRunLoopRunInMode`, so Cocoa `NSTimer`s backing `IupTimer` fire on
   schedule).
4. Call `IupFlush()` after waking and return `gui_queue_count() > 0`.
5. Never read from `waker`; `onde`'s reactor drains the pipe after `wait` returns.

#### Linux (`shim/gui_wait_gtk.c`, future)

Uses GLib's standard `GMainContext` poll integration on `g_main_context_default()` so both X11 and
Wayland sessions work with zero IUP patches:

1. Call `IupFlush()`; if `gui_queue_count() > 0`, return `1` immediately.
2. Acquire the default `GMainContext` (`g_main_context_acquire`), call `g_main_context_prepare`,
   and query its active poll descriptors (`g_main_context_query`) into a reusable `GPollFD` buffer,
   yielding `n_fds` and `glib_timeout_ms`.
3. Append one `struct pollfd` for `(int)waker` with `POLLIN` alongside the `GPollFD` entries.
4. Compute effective timeout `min(ms, glib_timeout_ms)` (treating negative `ms` as infinite) and
   call POSIX `poll()` once.
5. Copy revents back to the `GPollFD` array (excluding the appended `waker` entry), call
   `g_main_context_check` → `g_main_context_dispatch`, release the context, and call `IupFlush()`.
6. Never read from `waker`; return `gui_queue_count() > 0`.

> **GTK4 vs GTK3:** `gen2brain/iup-go` 4.1.0 includes both GTK4 and GTK3 drivers, both built on
> `GMainContext`. `gui_wait_gtk.c` uses only `glib.h` (`GMainContext`) and `<poll.h>`, making the
> wait implementation identical across GTK3 and GTK4. Primary Linux target is GTK4; GTK3 remains a
> build-time flag (`-DIUP_BACKEND=gtk3`) for older distros.

#### Windows (`shim/gui_wait_win32.c`, future)

Outlined in §3.6: waits on Win32 messages and a Win32 Event `HANDLE` via
`MsgWaitForMultipleObjects(1, &wakerHandle, FALSE, timeoutMs, QS_ALLINPUT)` followed by a
non-blocking `PeekMessageW` / `TranslateMessage` / `DispatchMessageW` pump and `IupFlush()`.

### 3.4 JavaScript API Surface and Safety Invariants

#### Mandatory FFI invariants

1. **No `IupSetAttribute`:** `IupSetAttribute` stores the caller's raw `const char*`, which
   dangles as soon as `onde:ffi` frees its temporary call buffer. `lib/binding.js` deliberately
   omits `IupSetAttribute` and routes every write through `IupStoreAttribute` (which copies).
2. **No `IupMainLoop` / `IupLoopStepWait`:** Never bound; the runtime event loop always owns
   scheduling via `onde:loop`.
3. **Canonical callback registry:** Callback names in IUP are inconsistent across classes
   (`ACTION` on `IupButton`, `CLOSE_CB` on `IupDialog`, `ACTION_CB` on `IupTimer`,
   `VALUECHANGED_CB` on `IupText`/`IupToggle`/`IupVal`). The binding maps JS event names
   (`onClick`, `onChange`, `onClose`, `onKey`, `onTick`, ...) through a per-widget-class table so
   unknown event names throw a `TypeError` instead of silently registering dead callbacks.
4. **Cocoa `TITLE` style workaround:** Scoped to `process.platform === "darwin"` (re-applying cached
   `FONT` / `ALIGNMENT` after a label `TITLE` update on AppKit).
5. **Deterministic cleanup:** All `ffi.Callback` objects (ideally just the single dispatcher) are
   closed on `quit()` / `close()`. Calling `gui.quit()` from inside a handler defers teardown via
   `setImmediate` so the active FFI trampoline unwinds cleanly before `IupClose()`.

#### Unified event dispatch (Messages + Closure sugar)

Both programming styles share the **single** shim `ffi.Callback` dispatcher and the **same**
non-re-entrant `gui_drain` queue:

- **Elm-style Messages (first-class, zero per-widget closures):**
  ```js
  const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Close: 3 });
  const inc = gui.button("+", { onClick: Msg.Inc });
  gui.dispatch((msg, ev) => { /* ... */ });
  ```
- **Inline JS Closures (convenience sugar):**
  ```js
  const inc = gui.button("+", { onClick: (ev) => { count += 1; label.title = String(count); } });
  ```
  Internally, passing a function mints a reserved negative `msg_id` (`-1`, `-2`, ...) stored in a
  JS `Map<number, Function>` and registers it with `gui_on(handle, cb, id)`. When `gui_drain`
  fires, negative IDs dispatch directly to the closure Map and positive IDs dispatch to the user's
  `gui.dispatch` handler. On `element.destroy()`, all minted IDs for that element are removed from
  the Map and `gui_forget(handle)` removes them in C.

This eliminates the prototype's biggest inconsistency: closures no longer allocate per-widget
`libffi` trampolines and no longer run re-entrantly inside `IupFlush()`.

#### Tier-1 Widget Set (v0.1)

| Category | Constructors |
| --- | --- |
| Containers & layout | `dialog`, `vbox`, `hbox`, `grid` (`IupGridBox`), `frame`, `scroll` (`IupScrollBox`), `tabs`, `split`, `fill`, `space` |
| Controls | `label`, `button`, `text` (single & multiline), `toggle` (checkbox), `list` (listbox & dropdown), `progress` (`IupProgressBar`), `slider` (`IupVal`), `separator` |
| Menus & system dialogs | `menu`, `submenu`, `item`, `fileDialog` (`IupFileDlg`), `messageDialog` (`IupMessageDlg`) |
| Non-visual | `timer` (`IupTimer`) |

- **Strict typed properties & validated string-literal enums:** Attribute enums (`Align`, `Expand`,
  `Resize`, `Orientation`, `DialogType`, `MessageType`, `MessageButtons`) use validated lowercase
  string literals (`el.expand = "horizontal"`, equal to `gui.Expand.Horizontal`), rejecting typos
  with `TypeError` while keeping VNodes JSON-serializable and avoiding redundant naming. Unknown
  property writes on the `Element` proxy throw `TypeError`; `.get(attr)` / `.set(attr, val)` remain
  the explicit escape hatch for raw IUP attributes. Full TypeScript declarations ship in
  `index.d.ts`.
- **Declarative VNodes, MVU, and dynamic collection factory:** Layered over the imperative widgets
  with zero C shim changes: `gui.h` (plain VNodes + function components), `gui.mount(vnode)`
  (prop diffing + keyed child patching via `IupInsert` / `IupMap` / `IupDetach` / `IupRefresh`),
  `gui.app({ init, update, view })` (microtask-batched Elm-style MVU), and `gui.factory(spec)`
  (keyed dynamic collection factory with isolated per-item state and targeted native mutations).
- **Close/quit lifecycle:**
  - `gui.run(options?)` returns `Promise<number>` resolved by `gui.quit(code = 0)`.
  - `quitOnLastWindow` defaults to `true`: when the last tracked dialog closes (and is not
    prevented), `gui.quit(0)` is triggered automatically.
  - `handleSignals` defaults to `true`: attaches `SIGINT`/`SIGTERM` handlers that call `gui.quit(0)`
    so `Ctrl-C` cleanly unregisters the loop source and invokes `IupClose()`, removing listeners on
    teardown.

### 3.5 Permissions and Security

No runtime permission changes are introduced:

- Under `--permission`, loading `@onde/gui-iup` requires `--allow-ffi` (for `ffi.dlopen`) and read
  access to the plugin directory (`--allow-read`), matching ADR-0011 and ADR-0012.
- Any future capability scoping (such as exempting a built-in plugin's own manifest-verified dylib
  from blanket `--allow-ffi`) remains a separate ADR-0012 follow-up.

### 3.6 Future Windows Release Considerations

The current implementation targets **macOS** (where a local native GUI environment is available;
Linux GTK/X11 and Windows GUI environments are deferred for now). To ensure future Linux and
Windows releases (`x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`,
`x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`) drop in without breaking `@onde/gui-iup`'s JS
API or shim design, the following Windows-specific items are tracked explicitly alongside the
Linux `GMainContext` design in §3.3:

1. **`onde:loop` waker handle on Windows (`crates/ln-sched/src/source.rs`):**
   - `WakerPipe` is currently a Unix self-pipe of `c_int` fds (returning `-1` on non-Unix).
   - Win32's `MsgWaitForMultipleObjects` cannot wait on a CRT `_pipe` fd; it requires a Win32 Event
     `HANDLE` (`CreateEventW` / `SetEvent` / `ResetEvent`), which is 64-bit pointer-sized on x64
     and ARM64.
   - When `ln-sched` is ported to Windows, `Waker` will back onto a Win32 Event `HANDLE` exposed as
     a pointer-sized value (matching the `intptr_t` parameter already specified in §3.2).
     `gui_wait_win32.c` will wait via
     `MsgWaitForMultipleObjects(1, &wakerEvent, FALSE, timeoutMs, QS_ALLINPUT)` and drain messages
     with `PeekMessageW` / `TranslateMessage` / `DispatchMessageW`.
2. **IUP backend choice (Win32 over WinUI):**
   - `gen2brain/iup-go` 4.1.0 ships both Win32 and WinUI drivers.
   - **Win32** is selected as the default for `@onde/gui-iup` because it links only built-in OS
     DLLs (`user32`, `gdi32`, `comctl32`, `comdlg32`, `ole32`, `shell32`), keeps `onde_gui.dll`
     small and self-contained, and avoids a Windows App SDK deployment dependency. WinUI can exist
     later as a separate opt-in plugin if Fluent styling is required.
3. **Visual styles (ComCtl32 v6) and Per-Monitor DPI v2:**
   - Because `onde.exe` is a general-purpose CLI runtime that should not require a GUI manifest for
     non-GUI workloads, `gui_wait_win32.c`'s init hook (`gui_os_init()`) should invoke
     `SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)` before `IupOpen()`
     and embed a ComCtl32 v6 manifest resource in `onde_gui.dll` activated via `CreateActCtxW` /
     `ActivateActCtx`.
4. **Console window vs GUI subsystem (`SUBSYSTEM:CONSOLE` vs `SUBSYSTEM:WINDOWS`):**
   - `onde.exe` stays `SUBSYSTEM:CONSOLE` for CLI/development use. For distributable standalone GUI
     apps, a future `ondec --gui` flag can emit a `SUBSYSTEM:WINDOWS` executable so launching from
     Explorer does not flash or retain a console window.
5. **CRT linkage, DLL locking, and `onde` prerequisites:**
   - Link `onde_gui.dll` against the dynamic UCRT (`/MD`) matching Rust's `*-pc-windows-msvc`
     targets.
   - Because Windows locks loaded `.dll` files on disk, teardown (`quit()` / `close()`) should
     always run `IupClose()` cleanly and support explicit `lib.close()` (`FreeLibrary`) when a host
     unloads the module.
   - Upstream `onde` prerequisites before Windows GUI plugins can execute: porting `ln-io`
     (currently Unix-only), `ln-sched`'s reactor/waker, and `onde:ffi`'s `libffi` Windows build.

## 4. Phased Delivery Plan

| Phase | Scope | Targets |
| --- | --- | --- |
| **Phase 1: Core plugin + macOS** *(current)* | Single combined `libonde_gui.dylib`, portable `gui_shim` + `gui_wait_cocoa.m`, Tier-1 widgets, unified message/closure dispatcher, `tuckbox plugin pack` + E2E test, update `examples/gui-counter` to `require("onde:plugin/@onde/gui-iup")`, docs | `aarch64-apple-darwin`, `x86_64-apple-darwin` |
| **Phase 2: Linux backend** *(deferred until Linux GUI dev/CI environment is available)* | `gui_wait_gtk.c` (`GMainContext` + `poll`), build script for `libonde_gui.so` (GTK4 primary, GTK3 option), headless test under `xvfb-run` | `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` |
| **Phase 3: Windows backend** *(after `onde` Windows port)* | `ln-sched` Win32 Event `HANDLE` waker, `gui_wait_win32.c` (`MsgWaitForMultipleObjects`), ComCtl32 v6 + DPI v2 init, `onde_gui.dll` build | `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` |

## 5. Verification Strategy

1. **Unit & contract tests (headless-safe):**
   - Attribute round-trips via `IupStoreAttribute` (including non-ASCII UTF-8 strings and long
     strings that would dangle under `IupSetAttribute`).
   - Typed enum rejection (`TypeError` on typos and wrong enum kinds) and unknown callback rejection.
   - Both message-enum dispatch and inline closure dispatch driven deterministically by `IupTimer`
     (verifying `drain` non-re-entrancy, `budget` handling, `destroy()` cleanup, and `quit()` from
     inside a handler).
   - Concurrent `setTimeout` / `fs.promises` / `http` completion waking a blocked `gui.run()` loop
     without delay.
2. **Packaging & resolution E2E:**
   - `tuckbox plugin pack` → `tuckbox plugin add` → `tuckbox plugin verify` →
     `onde` script importing `onde:plugin/@onde/gui-iup` (and failing gracefully under
     `--permission` without `--allow-ffi`).
3. **Performance regression check:**
   - Preserve the `examples/gui-counter/bench` methodology: idle wakeup count stays at the startup
     floor (no polling timer) and 20 ms timer dispatch tail latency stays ≤ 2 ms.

## 6. Risks and What Would Change This Decision

- **macOS signing and notarization:** Loading an unsigned third-party `.dylib` into a hardened,
  Developer-ID-signed `onde` binary requires either signing the plugin with the same Team ID or
  setting the `com.apple.security.cs.disable-library-validation` entitlement on `onde` release
  builds. This must be settled before publishing official signed macOS releases.
- **Linux GTK4 driver maturity / Wayland quirks:** If `gen2brain/iup-go`'s GTK4 driver shows
  regressions on common distros, Phase 2 can default to its mature GTK3 driver (`-DIUP_BACKEND=gtk3`)
  without changing `gui_wait_gtk.c` or the JS API.
- **Upstream fork inactivity:** Pinning the exact commit and licensing (MIT) allow `onde` to
  maintain a minimal fork if `gen2brain/iup-go` stalls, while keeping all loop integration in our
  own shim.
- **Custom 2D/GPU canvas workloads:** High-frequency custom rendering (`IupCanvas` / OpenGL / Skia)
  is out of scope for v0.1; if required later, it should be a separate optional plugin or extension
  so `@onde/gui-iup` keeps zero GL/GPU dependencies.
