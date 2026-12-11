# Bundling a C compiler into `ondec`

> **Design status (2026-12-01):** research only. No code changed, no decision taken. The question
> was "what if `ondec` carried its own little C compiler so `ondec build` works on a machine with no
> toolchain". Short answer: **it cannot work on the two cells where a missing toolchain hurts most
> (darwin, windows-msvc), it is a narrow and unproven win on Linux, and the thing the rest of the
> ecosystem ships for this problem is not a compiler.** Measurements and the one experiment that
> would change this are below.

Everything here was measured on this machine (macOS 27.2.1, arm64, Xcode 27 CLT, Apple clang 21)
unless marked **[inferred]**. Scratch work is in `/tmp`; the repository is untouched apart from this
note.

---

## 1. What the compiler is actually asked to do

`ondec build` hands the toolchain exactly one translation unit and one archive:

```c
/* 24 lines, 1,649 bytes for a 212-byte payload */
#include "onde.h"
static const unsigned char onde_payload[] = { 0x4f, 0x4e, /* … 16 bytes per line … */ };
int main(int argc, char **argv) {
    return onde_main_payload(onde_payload, sizeof onde_payload, argc, argv);
}
```

```
cc -I<sdk> app.c <sdk>/libonde-aarch64-apple-darwin.a -o app -liconv
```

The archive is 18,706,440 bytes in 550 `ar` members: Rust `std`, `ln-runtime`, the quickjs-ng C
objects, tokio/rustls/ring. The finished executable imports two dylibs:

```
/usr/lib/libiconv.2.dylib
/usr/lib/libSystem.B.dylib
```

So the toolchain has two jobs of wildly different weight. Measured, `crates/ondec` 0.1.0 with
`dist/sdk/0.1.0/aarch64-apple-darwin`:

| app | payload | generated C | `cc -c` | link | whole build |
| --- | ---: | ---: | ---: | ---: | ---: |
| hello world | 212 B | 1,649 B | 39 ms | 79 ms | 0.18 s |
| 60k functions | 13.0 MiB | 84,876,555 B | **7.62 s** | 0.098 s | 14.6 s |
| the same, `--embed section` | 13.0 MiB | 681 B | ~40 ms | 0.1 s | **6.3 s** |

Two conclusions, both already latent in [standalone-build-plan.md](../plans/standalone-build-plan.md) §6.1:

1. **The C frontend is a hex encoder.** For a large payload it is 52% of the entire build, and its
   only job is turning `0x4f, 0x4e, …` back into bytes. `--embed section` deletes that cost entirely
   (14.6 s → 6.3 s) without changing the compiler, the archive, or the output format.
2. **The link is cheap and irreducible.** 0.098 s for 550 objects, but it needs a linker that
   understands the cell's object format, the cell's libc, and the cell's startup files.

A bundled tiny compiler would attack (1), which is already solved, and would not touch (2), which is
the actual dependency. That inversion is the whole answer; the rest of this note is the evidence.

## 2. Three jobs, only one of them is small

| job | who does it today | how small can it get |
| --- | --- | --- |
| C source → object | `cc -c` | tiny: TCC's whole footprint is ~0.5 MB |
| object + `libonde.a` + libc → executable | the *driver's* linker (ld64, GNU ld, lld, link.exe) | not small: it is the platform's ABI, startup files and libc stubs |
| payload bytes → 6× C text → object | `ondec` itself (avoidable) | zero, with `--embed section` |

"Tiny C compiler" names job 1. The dependency users feel is job 2.

## 3. The candidates, checked

| compiler | codegen targets | object format out | needs a system assembler/linker | license | size | verdict for `ondec` |
| --- | --- | --- | --- | --- | --- | --- |
| **TCC** (mob) | i386, x86_64, arm, arm64, riscv64 | ELF objects; Mach-O/PE **executables only, from its own objects** | no (own linker) | LGPL-2.1 | 52 KB + 414 KB dylib + 52 KB `libtcc1.a` | see §3.1: cannot ingest `libonde.a` on darwin, and has no MSVC COFF reader |
| chibicc | x86-64 SysV | assembly | yes: GNU `as` + `ld` | MIT | ~10k lines | x86-64 Linux only; no link story |
| cproc + QBE | x86-64, aarch64, riscv64 | assembly (SysV ABI) | yes: `as` + `ld` | ISC / MIT | small | Linux/BSD only; macOS and COFF out |
| kefir | x86-64, aarch64 | assembly (GNU as) | yes | MIT | small | same |
| lacc / 8cc / scc | x86-64 | assembly | yes | MIT | tiny | same |
| clang | everything | Mach-O, ELF, COFF | no (lld) | Apache-2.0 | ~120 MB binary, SDK on top | works today; not tiny |
| zig (`zig cc`) | many | Mach-O? **no**; ELF, COFF | no (carries lld + libc) | MIT | 50.5–56.7 MiB compressed | a real toolchain, but no macOS target ([zig#16557](https://github.com/ziglang/zig/issues/16557)) |
| **the prebuilt launcher** (no compiler) | — | — | — | — | ~0 | see §6; the actual alternative |

Only clang (and MSVC's `cl`) emit Mach-O and COFF *objects*. Every "tiny" compiler either stops at
assembly or speaks one object format. That is not a maturity gap that a year will close; it is what
"tiny" is.

### 3.1 The TCC experiment (run here)

TCC's `mob` branch is actively developed and does have an arm64 backend and a Mach-O writer, so the
question had to be measured rather than guessed. Built from `mob@79ba990` (2026-11-27) with
`./configure --disable-static && make` on this machine:

```console
$ ./configure --disable-static && make   # config: Build OS Darwin arm64, Target OS Darwin, CPU arm64
$ ./tcc -v
tcc version 0.9.28rc 2026-11-28 mob@79ba990 (AArch64 Darwin)
$ ls -l tcc libtcc.dylib libtcc1.a
  52864 tcc     413696 libtcc.dylib    52482 libtcc1.a

$ ./tcc -B. hi.c -o hi && ./hi
tcc works                      # a self-contained C program links and runs: Mach-O arm64
```

It is genuinely impressive — a 52 KB binary over a 414 KB dylib that produces a working arm64 macOS
executable. Then the actual job:

```console
$ ./tcc -B. -I <sdk> app.c <sdk>/libonde-aarch64-apple-darwin.a -o app -liconv
tcc: error: unresolved reference to '_onde_main_payload'
$ ls -l app
app: 0 bytes                   # and the process exit status was 0
```

The symbol is in the archive (`nm -g` finds `_onde_main_payload` at `T`). The cause is a hard
architectural limit, reproduced with a three-line case:

```console
$ clang -c add.c -o add.o && ar rcs libadd.a add.o
$ ./tcc main.c libadd.a -o m
tcc: error: unresolved reference to '_add'

$ ./tcc -c add.c -o add-tcc.o && file add-tcc.o
add-tcc.o: ELF 64-bit LSB relocatable, ARM aarch64   # not Mach-O
$ clang main.c add-tcc.o -o m2
ld: unknown file type in 'add-tcc.o'
```

`tcc_object_type()` (`tccelf.c`) recognises exactly four inputs: an ELF relocatable, an ELF shared
object, an `ar` archive (whose members it then requires to be ELF relocatables), and TCC's own C67
COFF header. There is no Mach-O reader and no MSVC COFF reader, so it cannot read a Mach-O object,
cannot read a Mach-O archive, and on Windows cannot read an MSVC `.obj`/`.lib` either. The TCC list
says the same thing in one sentence: on Mach-O "you need to use TCC to compile C files into .o files
(which are ELF files), and then TCC to link those"
([tinycc-devel, 2020-06](https://lists.nongnu.org/archive/html/tinycc-devel/2020-06/msg00012.html)).

Two secondary findings worth recording for anyone who revisits this:

- **TCC's Mach-O linker exits 0 on link failure** and leaves a 0-byte file. `ondec` treats a
  successful status as success, so a bundled TCC would need an output-file check on top of the exit
  code to avoid shipping empty "builds". This is a known downstream trap
  ([vlang#32583](https://github.com/vlang/v/issues/32583)).
- **License.** TCC is LGPL-2.1, not MIT. Shipping a separate `tcc` executable is ordinary
  aggregation; linking `libtcc` into the `ondec` Rust binary creates the relink obligation LGPL §6
  is about. The separate-process form is the only cheap one.

## 4. The wall is the platform SDK, not the C parser

The macOS facts that decide this:

```console
$ ls /usr/lib/libSystem.B.dylib /usr/lib/crt1.o
ls: /usr/lib/libSystem.B.dylib: No such file or directory
ls: /usr/lib/crt1.o: No such file or directory

$ xcrun --show-sdk-path
/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk
$ ls <sdk>/usr/lib/libSystem.tbd <sdk>/usr/lib/crt1.o      # both exist
$ du -sh /Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk
334M
$ du -sh /Library/Developer/CommandLineTools
1.3G
```

Since Big Sur the system dylibs are in the dyld shared cache, not on disk. A linker therefore needs
the SDK's `.tbd` stubs and `crt1.o` to produce any Mach-O at all — and a developer without the
command line tools does not have them. **A bundled C compiler does not bundle the SDK.** TCC on
macOS is not an exception: its own `configure` took `Sysinclude` from the CLT SDK, and it links via
the SDK's `.tbd` files.

The same holds on the other cells, for different reasons:

| cell | what the link needs | does a tiny compiler supply it? |
| --- | --- | --- |
| `*-apple-darwin` | SDK `.tbd` stubs, `crt1.o`, ld64-class linking of Mach-O objects | no (TCC cannot read Mach-O objects at all) |
| `*-windows-msvc` | MSVC CRT, COFF `.lib`, `/MD` contract, `link.exe`/`lld-link` | no — no MSVC COFF reader (§3.1) |
| `*-linux-gnu` | `crt1.o`/`crti.o`, `libc.so`, dynamic loader | **maybe** — ELF-to-ELF, needs a test (§7) |
| `*-linux-musl` | `crt1.o`, `libc.a`, static linking | maybe, untested |

There is also the signature consequence, measured here. Appending bytes to a signed arm64 binary and
re-signing does not work, exactly as [standalone-build-plan.md](../plans/standalone-build-plan.md) Appendix B says:

```console
$ cp target/release/onde b && printf PAYLOAD >> b
$ codesign --force --sign - b
b: replacing existing signature
$ codesign --verify --strict b
b: main executable failed strict validation

$ cp target/release/onde c && codesign --remove-signature c
$ printf PAYLOAD >> c
$ codesign --force --sign - c
c: main executable failed strict validation
$ codesign --verify --strict c
c: code object is not signed at all
$ ./c -e '1+1'
Killed: 9                              # arm64 refuses an invalidly signed image outright
```

The mechanism matters: codesign derives the code limit from the Mach-O load commands, so bytes past
the last mapped segment are not part of the image and strict validation rejects them however often
you re-sign. Even removing the old signature first does not help. Bun truncates its file after
writing `__BUN` for this exact reason, and `postject` adds a segment instead of appending
([prior-art.md](prior-art.md) §2.3). There is no "link, then append" escape either.

## 5. What bundling TCC would actually buy

- **+0.5 MB on `ondec`** (15.0 MB today, 25 MB budget) — size is not the objection.
- **A build with no `cc`** on x86_64 Linux, if and only if the machine also has the libc development
  files the link needs (`libc6-dev`/`musl-dev`). A machine with no compiler usually has no headers
  and no `crt1.o` either; TCC does not carry them.
- **Nothing** on darwin and windows-msvc, which are the cells where the 1.3 GB CLT / 2–6 GB VS Build
  Tools download is the actual onboarding cliff.
- **Faster array builds** — TCC's own claim is "about 10 times faster than `gcc -O0`", which would
  cut the 7.6 s above to under a second. But `--embed section` already cuts the same 7.6 s to
  ~40 ms with no new dependency, and it is the better answer anyway.
- **A new failure surface**: an LGPL component, a `0.9.28rc` snapshot (last formal release: 0.9.27,
  2017), an unproven 550-object link, and a linker that reports success on failure.

## 6. The alternative everyone else ships: no compiler at all

If the goal is "`ondec build` works on a machine with no toolchain", the shipping answer in this
ecosystem is a prebuilt per-cell launcher plus an in-image payload, not a compiler:

| tool | how the payload gets in | compiler needed at build time |
| --- | --- | --- |
| Node SEA | `postject` adds a `NODE_SEA_BLOB` section/segment (ELF note, Mach-O segment, PE resource), then re-sign | no |
| Bun `--compile` | current main writes a `__BUN` segment and regenerates the signature; **truncates** because "codesign rejects bytes past the signature" | no |
| Deno `deno compile` | `denort` base binary + `d3n0l4nd` data section | no |
| pkg / nexe | appended VFS at a patched offset in a base Node | no |
| `ondec --packager wrappe` | appends to a prebuilt runner, unpacks at run time | no |

The research behind those is already in [prior-art.md](prior-art.md) §1–§3. The trade for `ondec`
would be:

- **+ injector.** A small per-format writer (Mach-O segment, ELF section/note, PE resource) that
  grows the image, writes the payload inside it, and drops the stale signature so the existing
  `--sign` step can re-sign. Bounded binutils-sized work, and it covers every cell instead of one.
- **+ a launcher per cell** in the SDK bundle (it is the same archive already linked, so roughly the
  size of today's hello-world output, 4.4–6.9 MB, downloaded once instead of linked per app).
- **− per-app dead-strip.** Measured today: hello world is 6.6 MiB with the SQLite-carrying archive
  and 4.4–4.6 MB without; a prebuilt launcher is that same number. The loss is small, and the
  `--embed section` path already has the same property.
- **Keep the current path** for users who have a compiler and want the last few percent.

That is a third packager, not a replacement, and it is the only design on the table that genuinely
removes the toolchain requirement for darwin and windows.

## 7. Recommendation

1. **Do not bundle a C compiler.** On darwin and windows-msvc it cannot work (§3.1, §4); on Linux it
   would still require the libc development files that the user is missing, for a ~0.5 MB saving in
   a 15 MB tool.
2. **If the C step's cost is the real complaint, close it with `--embed section`**, which already
   exists: 14.6 s → 6.3 s on a 13 MB payload, and the generated C drops from 84.9 MB to 681 B.
   Making section embedding the default above a payload threshold on ELF/Mach-O is a one-flag
   decision, not a dependency.
3. **If "builds without a toolchain" is the goal, build the launcher + injector packager** (§6). It
   is the only option that covers all four cells, it is smaller than a compiler, and its macOS
   constraint (payload inside the image, signature regenerated) is already solved by three projects.
4. **If someone still wants the Linux-only spike**, this is the experiment that would settle it —
   and it must run in a container with the libc development files and **no** C compiler, otherwise
   it proves nothing:

   ```sh
   # inside a container: libc6-dev (or musl-dev) present, no gcc/clang
   tcc -I sdk app.c sdk/libonde-x86_64-unknown-linux-gnu.a -o app -lpthread -ldl -lm
   ./app -e '1+1'
   ```
   Pass criteria: the binary runs after the project and SDK are deleted, `file` reports the right
   loader (or "statically linked"), a real app (not just hello world) works, and the musl cell
   links with `-static`. If any of that fails, or the link needs `crt1.o` that only libc-dev
   supplies anyway, the idea is closed for good.
   The x86_64 relocations Rust emits are mostly present in TCC (`x86_64-link.c` handles
   `R_X86_64_TLSGD/TLSLD/TPOFF/GOTTPOFF/DTPOFF32`), so this is a plausible win, not a fantasy — but
   it is a one-cell, one-arch win and the container still needs libc-dev.

The honest summary: `ondec` needs a **linker and a CRT**, not a C compiler. Bundling the compiler
treats a symptom; the two real options are "stop generating C for the payload" (§7.2) and "stop
linking per app" (§7.3).

## 8. Sources

- TCC `mob` branch, `mob@79ba990`, built here; `tccmacho.c`, `tccelf.c`, `libtcc.c` (`tcc_object_type`),
  `x86_64-link.c` TLS relocations: <https://github.com/tinycc/tinycc>
- TCC on Mach-O objects: <https://lists.nongnu.org/archive/html/tinycc-devel/2020-06/msg00012.html>
- TCC reporting success on a failed link: <https://github.com/vlang/v/issues/32583>
- cproc/QBE targets: <https://github.com/michaelforney/cproc>
- Zig release sizes (`ziglang.org/download/index.json`, 0.17.1): 50.5–56.7 MiB compressed per host
- Zig cannot supply the macOS SDK: <https://github.com/ziglang/zig/issues/16557>
- Node SEA injection and the macOS signing dance, Bun's `__BUN` segment, Deno's `denort`:
  [prior-art.md](prior-art.md) §1.3–§1.5, §2.3, §3.1
- The current design and its signing constraint: [standalone-build-plan.md](../plans/standalone-build-plan.md)
  §3, §6, Appendix B
