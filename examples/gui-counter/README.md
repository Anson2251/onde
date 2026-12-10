# gui-counter

Native desktop GUI examples for `onde`, consuming the first-party **`@onde/gui-iup`** plugin via
`onde:plugin/@onde/gui-iup` ([ADR-0017](../../docs/adr/0017-gui-plugin.md)).

- **`app.js`** — Imperative counter using Elm-style `gui.enum(...)` message dispatch.
- **`controls.js`** — Tier-1 controls (`text`, `toggle`, `slider`, `progress`, `list`, `tabs`,
  `menu`) using inline JS closure handlers routed through the same single C dispatcher.
- **`bench/`** — Idle wakeup and 20 ms timer dispatch-latency benchmark.

For a full declarative MVU + dynamic factory application, see
[examples/gui-todo/](../gui-todo/README.md).

## Build, pack & install

macOS (Cocoa) is currently supported (Phase 1):

```sh
# 1. Build libonde_gui.dylib and pack the .tar.zst plugin archive
./packages/gui-iup/scripts/pack.sh --build

# 2. Install into examples/gui-counter/plugins/@onde/gui-iup via tuckbox
(
  cd examples/gui-counter
  ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add \
    ../../dist/plugins/onde-gui-iup-*.tar.zst
)
```

## Run

```sh
./target/release/onde examples/gui-counter/app.js
./target/release/onde examples/gui-counter/controls.js
```

Close the window or press `Ctrl-C` to quit cleanly.

## Benchmark

```sh
REPS=3 BENCH_MS=3000 ./examples/gui-counter/bench/run.sh
```

`bench/run.sh` automatically packs `@onde/gui-iup` into a temporary `ONDE_PLUGIN_PATH` if you have
not installed it into `examples/gui-counter/plugins/` yet.

See [docs/gui-plugin.md](../../docs/reference/gui/plugin.md) for the full API reference and platform notes.
