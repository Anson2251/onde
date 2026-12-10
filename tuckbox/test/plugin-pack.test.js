"use strict";

// Dual-runtime tests for deterministic tar packing and `.tar.zst` plugin archives.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { tar, zstd, pluginStore } = require("../dist");

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

check("tar.pack and tar.list round-trip regular files, empty files, modes, and PAX long paths", () => {
  const longPath = `${"deep/segment/".repeat(12)}file.txt`;
  const raw = tar.pack([
    { path: "z.txt", data: Buffer.from("zeta"), mode: 0o644 },
    { path: "a/bin.sh", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
    { path: "empty.txt", data: Buffer.alloc(0) },
    { path: longPath, data: Buffer.from("long-path-content") },
  ]);
  // Deterministic: reversed input order produces byte-identical tar stream.
  const raw2 = tar.pack([
    { path: longPath, data: Buffer.from("long-path-content") },
    { path: "empty.txt", data: Buffer.alloc(0) },
    { path: "a/bin.sh", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
    { path: "z.txt", data: Buffer.from("zeta"), mode: 0o644 },
  ]);
  assert.ok(raw.equals(raw2), "tar.pack must be deterministic");

  const entries = tar.list(raw);
  assert.deepEqual(
    entries.map((e) => e.path),
    ["a/bin.sh", longPath, "empty.txt", "z.txt"],
  );
  assert.equal(entries[0].mode, 0o755);
  assert.equal(entries[1].data.toString("utf8"), "long-path-content");
  assert.equal(entries[2].data.length, 0);
  assert.equal(entries[3].data.toString("utf8"), "zeta");
});

check("tar.pack truncates long UTF-8 fallback ustar names on valid codepoint boundaries", () => {
  // 98 ASCII bytes + a 3-byte CJK character ('中' = E4 B8 AD) puts byte 100 mid-codepoint,
  // followed by a 4-byte emoji ('🚀' = F0 9F 9A 80) to exceed 100 bytes with no slash split.
  const utf8LongName = `${"a".repeat(98)}中🚀.txt`;
  const raw = tar.pack([{ path: utf8LongName, data: Buffer.from("utf8-ok") }]);

  // Layout: [0..512) PAX header, [512..1024) PAX payload, [1024..1536) ustar header.
  const ustarHeader = raw.subarray(1024, 1536);
  let nul = 0;
  while (nul < 100 && ustarHeader[nul] !== 0) nul += 1;
  const fallbackName = ustarHeader.subarray(0, nul).toString("utf8");
  assert.ok(!fallbackName.includes("\uFFFD"), `fallback ustar name split UTF-8: ${JSON.stringify(fallbackName)}`);
  assert.equal(fallbackName, "a".repeat(98));

  const entries = tar.list(raw);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].path, utf8LongName);
  assert.equal(entries[0].data.toString("utf8"), "utf8-ok");
});

check("tar.pack rejects unsafe and duplicate paths", () => {
  assert.throws(() => tar.pack([{ path: "../escape", data: Buffer.from("x") }]), {
    code: "ETARUNSAFE",
  });
  assert.throws(() => tar.pack([{ path: "/abs/file", data: Buffer.from("x") }]), {
    code: "ETARUNSAFE",
  });
  assert.throws(
    () =>
      tar.pack([
        { path: "dup.js", data: Buffer.from("1") },
        { path: "dup.js", data: Buffer.from("2") },
      ]),
    { code: "ETARBALL" },
  );
});

check("packPlugin produces a valid deterministic .tar.zst archive and rejects symlinks", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-pack-"));
  try {
    const srcDir = path.join(tmp, "my-plugin");
    fs.mkdirSync(path.join(srcDir, "lib"), { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, "onde.plugin.json"),
      JSON.stringify({
        format: "onde-plugin/1",
        name: "@acme/demo",
        version: "1.0.0",
        target: "aarch64-apple-darwin",
        artifacts: { native: { dylib: "lib/libdemo.dylib" } },
      }),
    );
    fs.writeFileSync(
      path.join(srcDir, "package.json"),
      JSON.stringify({ name: "@acme/demo", version: "1.0.0", main: "index.js" }),
    );
    fs.writeFileSync(path.join(srcDir, "index.js"), "module.exports = { ok: true };\n");
    fs.writeFileSync(path.join(srcDir, "lib", "libdemo.dylib"), Buffer.from("FAKE_DYLIB_BYTES"));

    const out1 = path.join(tmp, "out1.tar.zst");
    const out2 = path.join(tmp, "out2.tar.zst");
    const r1 = pluginStore.packPlugin(srcDir, { outPath: out1, level: 3 });
    const r2 = pluginStore.packPlugin(srcDir, { outPath: out2, level: 3 });

    assert.equal(r1.sha256, r2.sha256, "packing twice must be byte-identical");
    assert.equal(r1.fileCount, 4);

    const bytes = fs.readFileSync(out1);
    assert.equal(bytes.readUInt32LE(0), 0xfd2fb528, "archive must start with zstd magic");

    const entries = tar.list(zstd.zstdDecompress(bytes));
    assert.deepEqual(
      entries.map((e) => e.path),
      ["index.js", "lib/libdemo.dylib", "onde.plugin.json", "package.json"],
    );

    // Symlink in source directory is refused.
    fs.symlinkSync(path.join(srcDir, "index.js"), path.join(srcDir, "link.js"));
    assert.throws(() => pluginStore.packPlugin(srcDir, { outPath: path.join(tmp, "bad.tar.zst") }), {
      code: "ETARUNSAFE",
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`plugin-pack: ${passed} passed`);
