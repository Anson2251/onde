# web-streams-polyfill (vendored)

`ponyfill.js` is the unmodified `dist/ponyfill.js` from [web-streams-polyfill 4.5.1][upstream], the
WHATWG Streams reference implementation for ES2015+ runtimes. MIT, no dependencies.

| Field | Value |
|---|---|
| Version | 4.5.1 (npm `latest` on 2026-12-01) |
| Tarball | <https://registry.npmjs.org/web-streams-polyfill/-/web-streams-polyfill-4.5.1.tgz> |
| npm integrity | `sha512-pFmV/G8K9uKW3I3xx3vqpKYLBer7K1wZej5uU66zhtjzG1bfE6e+OHNxhmGb9UsXe+geX4/lndxJDgs7wbYO9g==` |
| `ponyfill.js` sha256 | `67e78881641f818767593f6e09085333a7006b61a7d5a5cb3af7c324822be1df` |
| Bytes | 71,716 |
| License | MIT (`LICENSE`); the same notice is in the file header |

## Why the ponyfill, not the polyfill

`dist/polyfill.js` replaces the global classes when it is evaluated. onde installs its own globals
from `js/lib/stream-web.js`, and `node:stream/web` plus the globals must expose the same objects, so
the ponyfill build is the one to embed. `js/lib/internal/web/streams.js` is the adapter.

The build's oxc pass drops comments, so the embedded string carries no header even though the
source file does. The release's third-party notices include this `LICENSE`; the source tree keeps
both the header and this file.

## Do not edit

The file is byte-identical to the published build. A local patch would be lost on the next update
and would fork the implementation whose WPT coverage is the reason to use it. Differences from Node
are recorded in `compat.md` (D92: validation message wording) rather than patched here.

## Updating

1. Download the tarball for the new version, check the npm integrity, and replace `ponyfill.js`.
2. Update the table above and the pinned version in `docs/m11-plan.md`.
3. `cargo build -p ln-runtime` (the bundler parses and re-minifies every file under `js/`), then run
   `test/js/spikes/web-streams-polyfill.js` in all three modes and diff the outputs.
4. Re-run `test/js/lib/stream-web.test.js`; update D92's message list if upstream changed one.

[upstream]: https://github.com/MattiasBuelens/web-streams-polyfill
