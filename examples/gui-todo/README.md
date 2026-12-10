# gui-todo

A complete native desktop Todo application built with **`@onde/gui-iup`**, demonstrating:

- **MVU (`gui.app` + `h`)** — unidirectional data flow (`Model → View → Update`) with microtask-batched re-renders.
- **Dynamic Collection Factory (`gui.factory`)** — keyed `TodoRow` factory that performs surgical native widget updates (`sync`) for adding, toggling, filtering, and deleting rows.
- **Function Components (`h(FilterButton, ...)`)** — reusable declarative view pieces.
- **Async Effects (`fs.promises`)** — non-blocking JSON persistence (`todos.json`) feeding back into MVU via `app.send(...)`.
- **Strict Typed Properties** — lowercase string-literal layout options (`expand: "horizontal"`, `align: "center"`).

## Setup & Run (macOS)

From the repository root:

```sh
# 1. Build libonde_gui.dylib and pack the plugin archive
./packages/gui-iup/scripts/pack.sh --build

# 2. Install @onde/gui-iup into examples/gui-todo/plugins/ via tuckbox
(
  cd examples/gui-todo
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-*.tar.zst
)

# 3. Run the Todo app
./target/release/onde examples/gui-todo/app.js
```

Tasks save automatically to `examples/gui-todo/todos.json` when run from source, or to the OS app-data directory when bundled (e.g. `~/Library/Application Support/Onde Todo/todos.json` on macOS). Override with `TODO_FILE=/path/to/file.json` or disable with `TODO_NO_SAVE=1`.

## Bundle as a Standalone App (`ondec bundle`)

After building the SDK (`make sdk`), bundle the Todo app with `@onde/gui-iup` JS glue compiled into the executable and only `onde.plugin.json` + `libonde_gui.dylib` staged on disk:

```sh
# Portable directory
./target/release/ondec bundle examples/gui-todo/app.js --sdk dist/sdk/0.1.0/aarch64-apple-darwin -o dist/todo

# Portable ZIP archive (preserves +x permissions)
./target/release/ondec bundle examples/gui-todo/app.js --sdk dist/sdk/0.1.0/aarch64-apple-darwin -o dist/todo.zip

# Native macOS .app bundle (ad-hoc signed)
./target/release/ondec bundle examples/gui-todo/app.js --sdk dist/sdk/0.1.0/aarch64-apple-darwin \
  -o dist/Todo.app --name Todo --bundle-id com.onde.todo --sign codesign:-
```

## Read the Guide

New to MVU or `@onde/gui-iup`? See [docs/guides/gui.md](../../docs/guides/gui.md) for a step-by-step introduction and [docs/reference/gui/README.md](../../docs/reference/gui/README.md) for the per-category widget reference.
