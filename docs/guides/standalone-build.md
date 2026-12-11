# Building a standalone onde app

`ondec` packages an `onde` app as one executable. The target machine does not need `onde`, Node,
`node_modules`, the project sources, or the SDK.

The default packager, `link`, compiles the bundled JavaScript to QuickJS bytecode and links it
against a static runtime library. The other packager, `wrappe`, packs a runtime binary and the app
files, then extracts them at run time. This guide covers `link`; the
[design record](../plans/standalone-build-plan.md) covers the trade between them.

## What you need

- A host build of `ondec`.
- An SDK for the target: `onde.h` and `libonde-<tuple>.a` (or `onde-<tuple>.lib` on Windows).
- A C compiler for the target. macOS uses `cc` from the Xcode command line tools. Linux uses `gcc`
  or `clang`. Windows uses `cl` or `clang-cl`.

If you have a release bundle, it contains `ondec`, `onde`, the SDK files, and `SHA256SUMS`. Unpack
it, run `ondec` from that directory, and pass the same directory to `--sdk`.

From a checkout, build both:

```sh
cargo build --release -p ondec
./scripts/build-sdk.sh
```

The script prints the SDK path, usually `dist/sdk/<version>/<tuple>`. The examples below use an
`aarch64-apple-darwin` cell. Confirm that the tool and the archive agree:

```sh
ondec --version
ondec sdk verify --sdk dist/sdk/0.1.0/aarch64-apple-darwin
```

```console
archive: dist/sdk/0.1.0/aarch64-apple-darwin/libonde-aarch64-apple-darwin.a
stamp:   ONDE-ABI:1;qjs=0.17.0;bc=28;endian=le;atom=ef94ec99;
engine:  quickjs-ng 0.17.0, bytecode 28, le-endian, atoms ef94ec99
sha256:  acb0e5b58f4a6bd7693a40429559180c0cb61a71c1025666bba36b5adb35cdb4
sums:    ok (SHA256SUMS)
```

Use the same release or checkout for both. The ABI stamp catches a mismatch, but a matching pair
avoids the error.

> The current alpha does not publish SDK assets yet, so pass `--sdk` explicitly. Once the release
> bundles exist, `ondec build` can download the cell into the SDK cache (`ondec sdk path` prints
> the directory) and `--sdk` becomes optional.

## Build your first app

Create a small ESM project:

```
hello/
  package.json
  src/main.js
```

```json
{
    "name": "hello",
    "type": "module"
}
```

```js
import { hostname } from "node:os";

const name = process.argv[2] ?? "world";
console.log(`hello ${name} from ${hostname()}`);
```

Build it. Replace `<sdk>` with the directory from the previous step.

```sh
ondec build src/main.js --sdk <sdk> -o hello
```

```console
ondec: built hello (aarch64-apple-darwin) — 1 module(s), 267 B payload, 6.0 MiB executable, 0.6s
```

Run it:

```console
$ ./hello Ada
hello Ada from your-machine.local
```

The binary does not read `src/main.js` at run time. To check that, copy it out of the project and
delete the sources. Do not delete the SDK if other projects use it.

```sh
cp hello /tmp/hello
rm -rf src package.json
/tmp/hello Ada
```

`-o` is relative to the current directory, and `ondec` creates missing parent directories. Without
`-o`, the output is named after the entry file.

## What the build does

`ondec build` runs four steps:

1. rolldown bundles the entry and every static import into ES modules, with the Node platform
   preset.
2. Each output module is compiled to QuickJS bytecode by the same engine as the SDK archive.
3. The modules are encoded into a payload table keyed by their path relative to the project root.
4. A generated C file embeds the payload and is compiled and linked against
   `libonde-<tuple>.a`. The result is stripped.

`-v` prints each step, including the SDK stamp and the exact link command. `--print-command` prints
the compiler command and stops before writing a binary, which is useful when a link fails on a new
machine.

```console
$ ondec build src/main.js --sdk <sdk> -o hello --print-command
cc -I<sdk> /tmp/ondec-build-XXXX/app.c <sdk>/libonde-aarch64-apple-darwin.a -o hello -liconv -lffi
strip hello
```

## Module names and project layout

`ondec` treats the nearest ancestor with `package.json` or `onde.plugins.json` as the project root.
`--outbase` overrides it. Each file the bundler emits becomes a payload entry, keyed by its path
relative to that root:

```
src/main.js
src/lib/greet.js
chunks/lazy-4f2a.js
```

The key is also the module's name at run time. A module at `src/main.js` sees:

```js
import.meta.url;      // "file:///src/main.js"
import.meta.filename; // "src/main.js"
import.meta.dirname;  // "src"
__filename;           // "src/main.js" in CommonJS modules
__dirname;            // "src"
```

Treat those names as payload keys. Passing one to `fs` looks for that path on disk, not in the
payload.

TypeScript and JSX entries work without a separate transpile step; rolldown reads `tsconfig.json`
for `paths`. A CommonJS entry works too. `ondec` rewrites `require.main === module` in the entry
chunk because the bundle is ESM, and prints a warning when it does. A computed `require(name)`
cannot be bundled, and a lazy `require()` of an external package becomes an eager import. The
[compatibility matrix](../reference/compat.md) records both cases.

## Bundle for distribution

`ondec build` writes one executable. If the app ships plugins or needs files copied beside the
executable, use `ondec bundle`, which builds the executable and arranges a portable directory, a
`.zip`, or a macOS `.app`.

```sh
ondec bundle src/main.js --sdk <sdk> -o release --name hello
```

```
release/
  hello
```

`--name` sets the executable name and defaults to the `-o` stem. Add `--asset` to copy a file or
directory beside the executable:

```sh
ondec bundle src/main.js --sdk <sdk> -o release --name hello --asset data/note.txt
```

```
release/
  hello
  note.txt
```

Read that file from a real path computed from `process.execPath`:

```js
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const file = join(dirname(process.execPath), "note.txt");
console.log(readFileSync(file, "utf8"));
```

A zip output is inferred from the suffix:

```sh
ondec bundle src/main.js --sdk <sdk> -o hello.zip
```

The archive contains `hello/hello`. A macOS app bundle works the same way:

```sh
ondec bundle src/main.js --sdk <sdk> -o Hello.app \
  --bundle-id com.example.hello --bundle-version 1.0.0 \
  --sign "codesign:Developer ID Application: Example Corp (TEAMID)"
```

The executable lands at `Contents/MacOS/Hello`, with a generated `Info.plist` and
`Contents/Resources/` for staged plugins and assets. `--format app` requires a macOS target.

A `.app` needs a signature that seals its resources. For local testing, `--sign codesign:-` applies
an ad-hoc signature, which is enough to run the bundle on the build machine.

## Plugins

For a native GUI app, `@onde/gui-iup` is a concrete plugin example. `tuckbox plugin add` installs
its JavaScript and native library under `plugins/@onde/gui-iup/` and records the set in
`onde.plugins.json`.

```sh
tuckbox plugin add /path/to/onde-gui-iup-0.1.0-aarch64-apple-darwin.tar.zst
```

`ondec bundle` discovers that set automatically. For an app whose entry is `app.js`, plugin
JavaScript is bundled into the payload and only the manifest and native artifacts are staged:

```sh
ondec bundle app.js --sdk <sdk> -o MyApp.app --name MyApp \
  --bundle-id com.example.myapp --sign codesign:-
```

```
MyApp.app/
  Contents/
    Info.plist
    MacOS/
      MyApp
    Resources/
      onde-plugins/
        @onde/gui-iup/
          onde.plugin.json
          lib/libonde_gui.dylib
```

A directory or zip bundle uses the same plugin layout, with `onde-plugins/` next to the executable.
The [GUI guide](gui.md) covers the app code and the plugin's widget API.

A plain `ondec build` skips discovery unless you pass `--bundle-plugins` or
`--plugin <id-or-dir>`. With `--bundle-plugins`, plugin glue is inlined and the binary-only files
are staged into `onde-plugins/` next to the executable.

`ondec bundle --no-bundle-plugins` does the opposite: plugin imports stay external and the full
plugin directory is copied to disk. Use it when the plugin JavaScript has to stay editable after
the build.

## Signing

`ondec` signs after it strips. On macOS:

```sh
ondec build src/main.js --sdk <sdk> -o hello \
  --sign "codesign:Developer ID Application: Example Corp (TEAMID)"
```

On Windows, the value is passed to `signtool /f`, so give it the certificate file:

```sh
ondec build src/main.js --sdk <sdk> -o hello.exe --sign "signtool:C:\certs\hello.pfx"
```

For any other signer, use a template. `{path}` is replaced with the file being signed:

```sh
ondec build src/main.js --sdk <sdk> -o hello \
  --sign "@codesign --force --sign - {path}"
```

Linux has no built-in signer in v1. `codesign:` and `signtool:` are refused for Linux targets;
use `--sign @<template>` with the Linux signing tool you already use. Notarization is a separate
macOS step with `xcrun notarytool` and `xcrun stapler`; `ondec` only produces the code signature.

## Cross-compile

`--target` selects the SDK cell and the ABI. `--cc` names the compiler driver, and `--cc-family`
tells `ondec` how to spell flags. A non-host target never falls back to the host `cc`.

```sh
ondec build src/main.js --target x86_64-unknown-linux-gnu \
  --cc-family zig --cc "zig cc -target x86_64-linux-gnu.2.31" \
  -o hello-linux
```

A static Linux binary comes from a musl cell:

```sh
ondec build src/main.js --target aarch64-unknown-linux-musl \
  --cc-family zig --cc "zig cc -target aarch64-linux-musl" \
  -o hello-arm64
```

For a cross target, if `--cc` is omitted, `ondec` reads `CC_<tuple>` with hyphens replaced by `_`,
for example `CC_x86_64_unknown_linux_gnu`. When neither is set, the build fails and names the
variable to define.

macOS targets need Apple's SDK. `zig cc` cannot supply it, so build darwin cells on a Mac with Apple
clang. The host cell is the path exercised end to end today; the other cells use the same pipeline,
and the plan's support matrix records their status.

## Size and startup

The defaults are bytecode modules, an uncompressed payload, and a stripped executable. A hello app
is about 6 MiB on macOS arm64 with the default archive, which includes SQLite.

- `--compress zstd:19` shrinks the payload and adds about 250 KB of decoder to the image. zstd
  decodes faster than zlib.
- `--compress zlib` costs no extra decoder because the runtime already links zlib. It compresses
  less than zstd.
- `--strip-source` removes source text from the bytecode. `Function.prototype.toString` and error
  source excerpts stop working.
- `--minify` shrinks the bundle and makes stack traces less useful.
- `--embed section` places the payload in a linker section instead of a C array. The runtime
  behavior is the same.
- `--no-strip` keeps symbols for debugging.
- `--no-bytecode` ships source instead of bytecode, for diagnosing a bytecode problem.

Compiled apps skip the parse at startup, so a large app starts much faster than the same sources
under `onde`. A small app saves only a few milliseconds.

## What changes at run time

- `process.argv` is `[exec, exec, ...args]`. `process.argv[1]` repeats the executable path, matching
  Node's single executable apps.
- `process.execPath` is the executable.
- Module names are payload keys, so stack traces show names like `src/main.js:12`.
- Imports resolve to builtins or payload keys. There is no `node_modules` and no disk fallback; a
  missing key is `ERR_MODULE_NOT_FOUND`.
- `fs` and `process.cwd()` use the real filesystem and working directory.
- Dynamic `import()` works. With `--splitting`, chunks become payload entries. Without it, a literal
  import is inlined.
- `worker_threads` does not work in a linked build yet. `--entry` adds the worker module to the
  payload, but the runtime still looks for the worker on disk (D63 in the compatibility matrix).
- Source maps are not consumed yet. Errors point into the bundle.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `--sdk ... is missing onde.h` | The directory is not an unpacked SDK | Pass the cell directory that holds `onde.h` and the archive |
| `missing libonde-<tuple>.a` | The SDK is for another target | Install the cell that matches `--target` |
| `the SDK archive was built for a different engine` | `ondec` and the SDK are from different versions | Use one release for both, or rebuild with `make sdk` |
| Exit code 78 at startup | The payload and runtime disagree on the engine | Rebuild with a matching SDK |
| `ERR_MODULE_NOT_FOUND` for a relative file | The file never entered the bundle | Use a static specifier so the bundler can include the file |
| App exits 0 and prints nothing | A `require.main` guard sits outside the entry chunk | Move the guard into the entry, or call the function directly |
| Worker cannot find its module | Workers resolve from disk, not payload keys (D63) | Track the compatibility matrix; the linked packager is not ready for workers |
| `version 'GLIBC_2.xx' not found` on the target | The archive was built against a newer glibc | Use a musl cell, or a cell built for the older floor |
| `cannot find -lpthread` on musl | glibc link flags on a musl cell | Drop `-lpthread` and `-ldl`, and link with `-static` |
| `ld: warning: ignoring file ...` | Wrong architecture | Match `--target` to the SDK cell and the compiler |
| `codesign --verify` fails on a `.app` | The outer bundle was never signed | Sign the bundle with `--sign codesign:-` or a real identity |

## Command reference

| Command | Use |
| --- | --- |
| `ondec build <entry>` | Bundle, compile, and link one executable |
| `ondec bundle <entry>` | Build a directory, `.zip`, or macOS `.app` with plugins and assets |
| `ondec sdk list` | List the SDK cells and their cache status |
| `ondec sdk install` | Download and verify a cell into the cache |
| `ondec sdk path` | Print the cache directory for a cell |
| `ondec sdk verify` | Check an unpacked SDK's checksums and ABI stamp |

`ondec build --help` lists the full flag set. The
[standalone build specification](../spec/standalone-build.md) is the normative reference.

## Where to read next

- [Standalone build design and implementation plan](../plans/standalone-build-plan.md) covers the
  payload format, the SDK matrix, and the packager trade-offs.
- [Standalone build specification](../spec/standalone-build.md) defines the CLI and binary formats.
- [Compatibility matrix](../reference/compat.md) lists what a compiled app does differently.
- [Tuckbox guide](tuckbox.md) covers plugin installation.
- [GUI guide](gui.md) covers native windows and `.app` bundles.
