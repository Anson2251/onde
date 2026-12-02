# dc-browser (vendored)

`index.js` is the unmodified CommonJS build (`dist/index.js`) of
[dc-browser 1.0.4](https://github.com/apm-js-collab/dc-browser), a browser-oriented implementation of
Node's `diagnostics_channel` API. MIT, no runtime dependencies.

| Field | Value |
|---|---|
| Version | 1.0.4 (npm `latest` on 2026-12-01) |
| Tarball | <https://registry.npmjs.org/dc-browser/-/dc-browser-1.0.4.tgz> |
| npm integrity | `sha512-7oEtnzNlcE+hr4OvO3GR6Gndgw8BhW+wKOEwMqSleyY7N29jbAxzyW5BaJl7qBCw+6OIxfMWtY0T+6dxq8RWLw==` |
| `index.js` sha256 | `1452abd4dd6ad1e27eea7dd8f196f7fb7ae6069707167f45f85ad3fbc6518989` |
| Bytes | 9,745 |
| License | MIT (`LICENSE`) |

## Why this build

`dist/index.js` is the CommonJS build, which the embedded loader evaluates without a wrapper. The
package's ESM build would work too, but the CJS one is what the loader and the CPU profile expect.
The polyfill's channel registry, `TracingChannel`, `bindStore`/`runStores` and `traceSync`/
`tracePromise`/`traceCallback` are the parts this project did not want to hand-roll; the adapter
`js/lib/diagnostics_channel.js` supplies the Node-shaped edges a browser build does not need.

## What the adapter adds (the file itself is untouched)

- `channel()`, `Channel#subscribe` and `tracingChannel()` throw Node's `ERR_INVALID_ARG_TYPE`
  instead of a bare `TypeError`.
- `Channel#publish` schedules a throwing subscriber's error as an uncaught exception on the next
  tick, as Node does, instead of the browser path `window.dispatchEvent(new ErrorEvent(...))`.
- The module exports Node's six names; dc-browser also exports `TracingChannel` and a default object,
  and Node exports neither.

## What is not implemented

Node 26's `BoundedChannel`/`boundedChannel` and `Channel#withStoreScope` are absent (compat D94).
They are newer than this build and not used by npm. `bindStore`/`runStores` drive
`AsyncLocalStorage.run`, which `node:async_hooks` provides (it also has `withScope`).

## Updating

1. Download the tarball for the new version, check the npm integrity, and replace `index.js`.
2. Update the table above and re-check the adapter's `_subscribers` probe: `publish` reads that
   field, and a rename must be caught at load, not on the first error path.
3. `cargo build -p ln-cli`, then run `test/js/lib/diagnostics_channel.test.js` under Node and onde.
4. Re-run `onde <npm-cli> ls` in a scratch project as the acceptance smoke test.
