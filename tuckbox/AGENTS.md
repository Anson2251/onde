# `tuckbox/` — Package & Plugin Manager Guide

`tuckbox` is a small npm-compatible package manager and local `.tar.zst` plugin manager written in
TypeScript and executed on both `onde` and Node with identical output. It is a **standalone pnpm
project** (excluded from root `oxlint`/`oxfmt`).

Read [tuckbox/README.md](README.md), [docs/guides/tuckbox.md](../docs/guides/tuckbox.md), and
[docs/spec/plugins.md](../docs/spec/plugins.md).

## Layout

- `src/` — TypeScript source (`cli.ts`, `commands.ts`, `plugin-commands.ts`, `index.ts`, `types.ts`).
- `src/lib/` — package install/resolve/lockfile/registry/semver/store/tar/zstd + plugin
  manifest/lock/store modules.
- `dist/` — compiled CommonJS output (`tsc -p tsconfig.json`). `onde` runs `dist/`, not `src/`.
- `bin/tuckbox.js` — CLI entry point.
- `test/` — CommonJS parity tests (`test/run.js`) plus mock registry/graph fixtures.

## Commands

```sh
cd tuckbox
pnpm build          # compile src/ -> dist/ (CommonJS)
pnpm typecheck      # tsc --noEmit
pnpm test           # runs test/*.test.js under BOTH node and onde (identical output required)
pnpm test:net       # adds real-registry network test (TUCKBOX_NET=1)
```

Runtime commands: `install`, `ci`, `add`, `remove`, `ls`, plus `plugin <subcommand>` (local
`.tar.zst` pack/add/manage workflow using `onde.plugins.json` and `onde.plugins.lock`).

## Design Constraints

- **CommonJS build output:** Do not rely on TypeScript execution or ESM loader features in `onde`.
- **Flat `node_modules`:** `onde`'s resolver walks `node_modules` and canonicalizes realpaths; do
  not switch to a symlink farm.
- **Hardlinked content-addressed store:** Tarballs unpack into `.tuckbox/store/` and hardlink into
  `node_modules` (falling back to copy on `EXDEV`).
- **Lockfile-only `ci`:** `install` and `ci` rebuild `node_modules` from scratch so stale packages
  cannot survive.
- **Whole-buffer zlib:** Note the current memory constraint documented in `tuckbox/README.md`.
- **Tests must pass identically on Node and `onde`:** Never rely on runtime-only behavior in tests.

Rebuild `dist/` (`pnpm build`) after any `src/` edit before running `onde bin/tuckbox.js` or tests.
If CLI commands, lockfile format, or plugin manifest rules change, update `docs/spec/plugins.md`
and `docs/guides/tuckbox.md` (see [docs/AGENTS.md](../docs/AGENTS.md)).
