# Tuckbox: install packages and plugins

Tuckbox is the package and plugin manager for `onde` projects. It reads a `package.json`, resolves
ranges against the npm registry, and writes a `node_modules` tree that Node and `onde` both resolve.
It also installs and verifies local `.tar.zst` plugin archives.

The CLI is JavaScript. It runs on `onde` and on Node, and both produce the same output.

The two halves are independent:

- `tuckbox install` and its companions manage npm packages.
- `tuckbox plugin` manages `onde` plugins.

## Run tuckbox

From a checkout, build the CLI once:

```sh
cd tuckbox
pnpm install
pnpm build
```

Run it with `onde` or Node:

```sh
../target/release/onde bin/tuckbox.js install
node bin/tuckbox.js install
```

An alias keeps the rest of this guide short:

```sh
alias tuckbox='/path/to/onde /path/to/tuckbox/bin/tuckbox.js'
```

The commands below assume that alias. If `dist/` is missing, the launcher says so and exits; run
`pnpm build` first.

## Install packages

A project starts with a `package.json`. Dependencies can be ranges or exact versions:

```json
{
    "name": "my-app",
    "version": "1.0.0",
    "private": true,
    "dependencies": {
        "is-number": "^7.0.0"
    }
}
```

```sh
tuckbox install
```

```console
installed 1 package
```

`install` resolves each range to the highest published version, writes `tuckbox.lock.json`, and
rebuilds `node_modules/` from scratch. A package that left the graph does not survive the rebuild.

Keep `node_modules/` and `.tuckbox/` out of version control:

```text
node_modules/
.tuckbox/
```

Commit `package.json` and `tuckbox.lock.json`.

## Add, remove, and list packages

```sh
tuckbox add is-number
tuckbox add "is-number@^7.0.0"
tuckbox remove is-number
tuckbox ls
```

A bare name pins `^latest`, as npm does:

```console
$ tuckbox add is-number
added is-number@"^7.0.0"
installed 1 package
```

`add` writes the range to `dependencies` and reinstalls. `remove` drops the package from
`dependencies` or `devDependencies` and reinstalls.

`ls` reads the lockfile, not the registry, and indents nested copies:

```console
$ tuckbox ls
is-number@7.0.0

1 package
```

The CLI shows dev dependencies with `(dev)`.

## Recreate a tree from the lockfile

```sh
tuckbox ci
```

```console
installed 1 package
```

`ci` never resolves ranges and never asks the registry what to install. It checks that every
dependency in `package.json` has a lock entry whose version satisfies the range, then materializes
the tree from the lockfile. It still downloads tarballs that are not already in `.tuckbox/cache`,
but it does not choose a different version.

It fails when the lockfile is missing, when a dependency has no lock entry, or when the locked
version no longer satisfies the range. The message names `tuckbox install` as the fix.

Use `tuckbox ci` in CI and release scripts. Use `tuckbox install` when `package.json` changes on
purpose, then commit the updated lockfile.

`--prod` skips `devDependencies` for both commands.

## What it writes

```
my-app/
  package.json
  tuckbox.lock.json
  node_modules/
  .tuckbox/
    store/
      <sha512>/
    cache/
```

`tuckbox.lock.json` is keyed by install path and pins every resolved version. It belongs in version
control.

`node_modules/` is a complete tree, rebuilt on every `install` or `ci`. Its files are hardlinks into
`.tuckbox/store/`, so `realpath` stays canonical and `__dirname`, module resolution, and bundlers
see a normal install.

`.tuckbox/store/` holds one unpacked copy of each tarball, keyed by its SHA-512. `.tuckbox/cache/`
holds downloaded tarballs so a retry does not download again. Neither belongs in version control.

Tuckbox writes its own lockfile. An npm `package-lock.json` is ignored.

## Registry and ranges

The default registry is `https://registry.npmjs.org`. A mirror or private registry goes through the
global flag:

```sh
tuckbox install --registry https://registry.example.com
```

Ranges support exact versions, `^`, `~`, comparisons, `||`, wildcards, hyphen ranges, and npm's
prerelease rules. `latest` resolves through the registry's `dist-tags`. `--verbose` reports each
step.

## Plugins

A tuckbox plugin is a directory with a `package.json` and an `onde.plugin.json`, packed as a
`.tar.zst` archive. `tuckbox plugin add` installs one into `plugins/<id>/` and records it in two
files:

- `onde.plugins.json` declares each plugin and the archive path it came from.
- `onde.plugins.lock` records the archive hash and the hash of every installed file.

Commit both files. They are what `tuckbox plugin install` and `tuckbox plugin ci` replay. The
archive itself must stay where the `source` path points; tuckbox does not download plugin archives.

### Add a plugin

The GUI plugin is a concrete example:

```sh
tuckbox plugin add /path/to/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst
```

```console
added @onde/gui-iup@0.1.0 (aarch64-apple-darwin) -> plugins/@onde/gui-iup
```

The plugin is now at `plugins/@onde/gui-iup/`. `onde` finds it from the project root, and
`ondec bundle` stages it into a standalone app. See the
[standalone build guide](standalone-build.md).

`tuckbox plugin add` accepts several archives at once. Each archive is checked for format, target,
and `engines.onde` before it is unpacked.

The plugin store keeps only the active fingerprint per plugin ID. Re-adding an identical archive
is skipped; rebuilding the same version with different contents emits a warning and replaces it;
installing a newer version removes the previous stored copy.

### Pack a plugin

```sh
tuckbox plugin pack packages/gui-iup
```

```console
packed @onde/gui-iup@0.1.0 (aarch64-apple-darwin) -> onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst (661856 bytes, 12 files, sha256=3ac78b...)
```

The default output is in the current directory and is named
`<safe-name>-<version>-<target>.tar.zst`. Use `-o <file>` to choose another path. `--level <1-22>`
sets the zstd compression level; the default is 3.

The source directory must contain `package.json` and `onde.plugin.json`. Symlinks, absolute paths,
`..` segments, and duplicate entries are refused. The archive is deterministic, so the same source
tree produces the same bytes.

### Restore, verify, and remove plugins

```sh
tuckbox plugin install
tuckbox plugin ci
tuckbox plugin verify
tuckbox plugin remove @onde/gui-iup
tuckbox plugin ls
```

```console
$ tuckbox plugin install
installed 1 plugin

$ tuckbox plugin verify
ok       @onde/gui-iup@0.1.0 (12 files)
verified 1 plugin

$ tuckbox plugin ls
@onde/gui-iup@0.1.0 (aarch64-apple-darwin) [ok]
```

`plugin install` materializes every plugin in `onde.plugins.json` and rewrites `onde.plugins.lock`.
Run it after cloning a project, or after changing the declared set.

`plugin ci` replays the lockfile and fails if `onde.plugins.json` and `onde.plugins.lock` disagree,
or if a declared file hash has changed. Use it in CI.

`plugin verify` re-hashes the files already on disk and reports drift. `plugin remove` deletes a
managed plugin and updates both JSON files.

On `onde`, `plugin ls` also reports built-in and shadowed plugins.

### Target and engine checks

`plugin add` and `plugin install` compare the archive's `target` with the host tuple. A plugin built
for another platform fails with `ERR_PLUGIN_TARGET`. Pass `--target <triple>` when preparing a tree
for another target.

`engines.onde` is checked against the running `onde` version. `--ignore-engines` skips that check
when you know the plugin works.

`plugin remove` only removes plugins recorded in `onde.plugins.lock`. A hand-vendored directory
under `plugins/` is refused with `ERR_PLUGIN_UNOWNED`; delete it yourself if that is intended.

## What it does not do

Tuckbox covers the common registry dependency case. These gaps are known and deliberate:

- Lifecycle scripts (`preinstall`, `postinstall`, `prepare`) are not run.
- `.bin/` links are not created.
- `peerDependencies` are not installed or validated.
- `optionalDependencies` are skipped.
- Native builds (`node-gyp`, install scripts) never run.
- `publish`, `outdated`, `audit`, and workspaces are absent.
- Only registry ranges and exact versions are accepted. `file:`, `git:`, `http:`, `link:`,
  `workspace:`, and `npm:` aliases are rejected.
- `package-lock.json` is ignored.
- zlib is whole-buffer, so peak memory for one package is roughly its compressed size plus its
  unpacked size.

A package that relies on scripts, bin links, a native build, or a git dependency will not work as
it does under npm. Check the list above before choosing it.

## Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `no package.json in ...` | The command ran outside the project root | Run it from the directory that holds `package.json` |
| `no tuckbox.lock.json - run tuckbox install first` | `ci` or `ls` ran before the first install | Run `tuckbox install` |
| `package.json requires X but the lockfile has no ...` | `package.json` changed and the lock is stale | Run `tuckbox install` |
| `the lockfile pins X, which does not satisfy ...` | A range changed after the lock was written | Run `tuckbox install` |
| `ETARGET: no version of X satisfies "..."` | A typo or an impossible range | Check the name and range, or use `latest` |
| `EINTEGRITY: tarball integrity mismatch` | A corrupted download or cache entry | Remove `.tuckbox/` and run `tuckbox install` again |
| `ETARBALL: tarball not found` | The registry has no tarball for that version | Retry, check the version, or use another registry |
| `ETARUNSAFE` | An archive contains a symlink, an absolute path, or a `..` path | Rebuild the archive; do not install it |
| `ERR_PLUGIN_TARGET` | The plugin targets another platform | Use the archive for this host, or pass `--target` for a cross tree |
| `ERR_PLUGIN_ENGINE` | The plugin needs a newer `onde` | Upgrade `onde`, or pass `--ignore-engines` |
| `ERR_PLUGIN_LOCK_MISMATCH` | `onde.plugins.json` and `onde.plugins.lock` disagree | Run `tuckbox plugin install` if the set is correct |
| `ERR_PLUGIN_UNOWNED` | The directory is not recorded in the plugin lock | Delete it manually only if you mean to |
| `ERR_PLUGIN_INTEGRITY` | An installed plugin file changed or is missing | Delete `plugins/<id>/` and run `tuckbox plugin install` |

## Command reference

Packages:

| Command | Use |
| --- | --- |
| `tuckbox install` | Resolve `package.json`, write the lockfile, rebuild `node_modules` |
| `tuckbox ci` | Rebuild from the lockfile and fail if `package.json` disagrees |
| `tuckbox add <name>[@range]` | Add a dependency and install |
| `tuckbox remove <name>` | Remove a dependency and install |
| `tuckbox ls` | Print the resolved tree from the lockfile |

Plugins:

| Command | Use |
| --- | --- |
| `tuckbox plugin pack [dir]` | Pack a plugin directory into a `.tar.zst` archive |
| `tuckbox plugin add <archive>` | Install one or more local plugin archives |
| `tuckbox plugin install` | Materialize the set in `onde.plugins.json` |
| `tuckbox plugin ci` | Replay `onde.plugins.lock` and check the declarations and hashes |
| `tuckbox plugin verify` | Re-hash the installed plugin files |
| `tuckbox plugin remove <id>` | Remove a managed plugin |
| `tuckbox plugin ls` | List installed plugins and their status |

Global flags: `--registry <url>`, `--prod`, `--verbose`. Plugin flags: `--target <triple>`,
`--ignore-engines`. Pack flags: `-o <file>`, `--level <1-22>`.

Exit codes: `0` success, `1` a failure the user can act on, `2` a usage error.

## Where to read next

- [Tuckbox design and implementation plan](../plans/tuckbox-plan.md) covers resolution, the store,
  the lockfile, and the test harness.
- [Plugin specification](../spec/plugins.md) defines the archive, manifest, and lockfile schemas.
- [Standalone build guide](standalone-build.md) covers bundling a plugin app with `ondec`.
- [GUI guide](gui.md) covers the `@onde/gui-iup` app and widget API.
