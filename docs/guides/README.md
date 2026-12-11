# Guides

Step-by-step tutorials and workflow guides for building, securing, and shipping apps with **`onde`**.

> [← Docs Home](../README.md) · [API Reference →](../reference/README.md)

| Guide | What You'll Learn |
| --- | --- |
| [Getting Started with Native GUIs (`@onde/gui-iup`)](gui.md) | First window (imperative & MVU), the 4 `h.*` signature rules, `ref`, async I/O, `gui.factory`, `surface`, and permissions. |
| [FFI Guide (`onde:ffi`)](ffi.md) | Loading C libraries with `dlopen`, typed boxers, structs, `Callback`, and `using` / `Symbol.dispose`. |
| [Permissions Guide (`--permission`)](permissions.md) | Capability flags (`--allow-*`), JSONC policy files, runtime queries, and security boundaries. |
| [Standalone Builds & App Bundles (`ondec`)](standalone-build.md) | Building a single executable, then packaging a directory, `.zip`, or macOS `.app` with plugins and assets. |
| [Tuckbox Package & Plugin Manager](tuckbox.md) | Installing npm packages, replaying `tuckbox.lock.json`, and managing local `.tar.zst` plugins on `onde`. |
