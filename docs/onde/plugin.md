# `onde:plugin`

Read-only plugin introspection module and `onde:plugin/<id>` module resolution rule.

- **Specifier:** `require("onde:plugin")` / `import plugin from "onde:plugin"` (introspection);
  `require("onde:plugin/<id>")` / `import ... from "onde:plugin/<id>"` (loading a plugin's JS glue)
- **Cargo feature:** Always included
- **Permission gate:** `onde:plugin` uses ordinary `fs.read`; native `dlopen` inside a plugin's
  glue uses `ffi.load` (`--allow-ffi`)
- **Design record:** [ADR-0012](../adr/0012-plugins.md) · [plugins-plan.md](../plugins-plan.md)

## Overview

`onde` has **no runtime plugin loader and no host ABI**:
- `require("onde:plugin/<id>")` (or ESM `import`) resolves `<id>` across the ordered plugin roots
  and loads the plugin's JavaScript glue through the ordinary module loader.
- `onde:plugin` lets applications inspect installed plugin roots and manifests without loading or
  executing any plugin.

## Plugin root precedence (`onde:plugin/<id>`)

Roots are searched in strict order with **no upward walk** per specifier:

1. **`ONDE_PLUGIN_PATH`** (`:`-separated on Unix, `;`-separated on Windows) — explicit operator
   override.
2. **Built-in root** (`<exe-dir>/onde-plugins/`) — plugins shipped beside the `onde` executable
   (`builtin: true`).
3. **Project root** (`<project>/plugins/`, or `Config::plugin_roots` for embedders) — anchored once
   at startup at the nearest ancestor of the entry point (or cwd) containing `onde.plugins.json` or
   `package.json`.

A plugin `<id>` must be an npm-style package name (`name` or `@scope/name`) with **no subpath**
(`onde:plugin/@acme/geo/extra` throws `ERR_INVALID_MODULE_SPECIFIER`). Inside the matched
`<root>/<id>/` directory, entry files resolve through `package.json` (`exports`, `main`, or
`index.js`).

## Introspection API (`onde:plugin`)

### `roots()`

Returns a frozen array of `{ dir, builtin, error }` objects describing each configured plugin root:
- `dir`: absolute path of the root directory.
- `builtin`: `true` for `<exe-dir>/onde-plugins/`, `false` otherwise.
- `error`: `null` when readable (or not yet created), or an error code/message (such as
  `"ERR_ACCESS_DENIED"`) when unreadable under `--permission`. Never throws.

### `list()`

Scans every readable root in precedence order and returns an array of frozen records:

```ts
{
  id: string,           // e.g. "@acme/geo"
  dir: string,          // absolute path to the plugin directory
  manifest: object | null, // parsed onde.plugin.json, or null if absent
  active: boolean,      // true for the copy `onde:plugin/<id>` resolves to
  usable: boolean,      // true when active and compatible with this host/runtime
  reason: null | "target" | "engine" | "shadowed" | "unreadable",
  builtin: boolean,
}
```

### `manifest(id)`

Returns the parsed `onde.plugin.json` of the active copy of `id` (or `null` when the plugin has no
manifest). Throws `ERR_PLUGIN_NOT_FOUND` if `id` is not present in any readable root.

### `resolve(id)`

Returns the absolute directory path of the active copy of `id`. Plugin glue modules should resolve
their own dylib path via `onde:plugin.resolve(id)` rather than `__dirname` so the same glue works
in both interpreted and compiled (`ondec`) deployments. Throws `ERR_PLUGIN_NOT_FOUND` if missing.

## Example

```js
const path = require("path");
const plugin = require("onde:plugin");
const ffi = require("onde:ffi");

// Inside plugins/@acme/geo/index.js:
const dir = plugin.resolve("@acme/geo");
const lib = ffi.dlopen(path.join(dir, "lib", "libgeo.dylib"), {
    add: { args: [ffi.i32, ffi.i32], ret: ffi.i32 },
});
module.exports = { add: lib.symbols.add };
```

```js
// Inside application code:
const geo = require("onde:plugin/@acme/geo");
console.log(geo.add(20, 22)); // 42
```

## Error codes

| Code | Raised by | Meaning |
|---|---|---|
| `ERR_PLUGIN_NOT_FOUND` | `onde:plugin.manifest(id)` / `resolve(id)` | Plugin `id` was not found in any readable root |
| `ERR_MODULE_NOT_FOUND` | `require("onde:plugin/<id>")` / `import` | Plugin `id` was not found (message lists searched roots) |
| `ERR_INVALID_MODULE_SPECIFIER` | `require("onde:plugin/...")` / `import` | Invalid plugin id or unexpected subpath (`onde:plugin/@acme/geo/extra`) |
| `ERR_UNSUPPORTED_DIR_IMPORT` | ESM `import "onde:plugin/<id>"` | `exports` target points to a directory |
