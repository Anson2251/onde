"use strict";

// Dual-runtime end-to-end test for `tuckbox plugin` subcommands:
// pack -> add -> ls -> verify -> tamper/drift -> ci replay -> remove (with vendored protection).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pluginCommands, pluginLock, pluginStore } = require("../dist");
const { parseArgs } = require("../dist/cli");

const HOST_TARGET = "aarch64-apple-darwin";

function makeCtx(dir) {
  const stdout = [];
  const stderr = [];
  return {
    dir,
    verbose: false,
    hostTarget: HOST_TARGET,
    runtimeVersion: "0.1.0",
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
    stdout,
    stderr,
  };
}

function writePluginFixture(dir, manifest, files) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "onde.plugin.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: manifest.name, version: manifest.version, main: "index.js" }, null, 2),
  );
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

check("CLI parses tuckbox plugin subcommands without affecting npm commands", () => {
  const p1 = parseArgs(["plugin", "pack", "./src", "-o", "out.tar.zst", "--level", "5"]);
  assert.equal(p1.command, "plugin");
  assert.equal(p1.pluginSubcommand, "pack");
  assert.deepEqual(p1.positional, ["./src"]);
  assert.equal(p1.outPath, "out.tar.zst");
  assert.equal(p1.level, 5);

  const p2 = parseArgs(["plugin", "add", "a.tar.zst", "--target", "x86_64-unknown-linux-gnu"]);
  assert.equal(p2.command, "plugin");
  assert.equal(p2.pluginSubcommand, "add");
  assert.equal(p2.target, "x86_64-unknown-linux-gnu");

  // Existing npm command parsing stays unchanged.
  const npm = parseArgs(["add", "ms@^2.0.0", "--prod"]);
  assert.equal(npm.command, "add");
  assert.equal(npm.prod, true);
  assert.deepEqual(npm.positional, ["ms@^2.0.0"]);
});

check("full local lifecycle: pack -> add -> ls -> verify -> tamper -> ci -> remove", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-e2e-"));
  try {
    const fixtures = path.join(tmp, "fixtures");
    const project = path.join(tmp, "project");
    const dist = path.join(project, "dist");
    fs.mkdirSync(dist, { recursive: true });

    // 1. Create a scoped native plugin and a target:"any" plugin.
    const geoSrc = path.join(fixtures, "acme-geo");
    writePluginFixture(
      geoSrc,
      {
        format: "onde-plugin/1",
        name: "@acme/geo",
        version: "1.4.2",
        target: HOST_TARGET,
        engines: { onde: ">=0.1.0" },
        artifacts: { native: { dylib: "lib/libgeo.dylib" } },
      },
      {
        "index.js": "module.exports = { area: (r) => 3.14 * r * r };\n",
        "lib/libgeo.dylib": Buffer.from("DUMMY_NATIVE_DYLIB"),
      },
    );

    const helperSrc = path.join(fixtures, "sys-helper");
    writePluginFixture(
      helperSrc,
      {
        format: "onde-plugin/1",
        name: "sys-helper",
        version: "0.2.0",
        target: "any",
      },
      {
        "index.js": "module.exports = { kind: 'system-ffi' };\n",
      },
    );

    // 2. Pack both into project/dist/*.tar.zst.
    const geoArc = path.join(dist, "acme-geo.tar.zst");
    const helperArc = path.join(dist, "sys-helper.tar.zst");
    const packGeo = pluginStore.packPlugin(geoSrc, { outPath: geoArc });
    const packHelper = pluginStore.packPlugin(helperSrc, { outPath: helperArc });
    assert.equal(packGeo.manifest.name, "@acme/geo");
    assert.equal(packHelper.manifest.target, "any");

    // 3. `tuckbox plugin add` both archives.
    const addCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginAdd(addCtx, [geoArc, helperArc]), 0);
    assert.deepEqual(addCtx.stdout, [
      `added @acme/geo@1.4.2 (${HOST_TARGET}) -> plugins/@acme/geo`,
      "added sys-helper@0.2.0 (any) -> plugins/sys-helper",
    ]);

    const set = pluginLock.readPluginSet(project);
    assert.equal(set.format, "onde-plugin-set/1");
    assert.equal(set.plugins["@acme/geo"].source, "./dist/acme-geo.tar.zst");
    assert.equal(set.plugins["sys-helper"].source, "./dist/sys-helper.tar.zst");

    const lock = pluginLock.readPluginLock(project);
    assert.equal(lock.format, "onde-plugin-lock/1");
    assert.equal(lock.plugins.length, 2);
    assert.equal(lock.plugins[0].id, "@acme/geo");
    assert.equal(lock.plugins[0].sha256, packGeo.sha256);
    assert.equal(Object.keys(lock.plugins[0].files).length, 4);

    // 4. `tuckbox plugin ls` and `verify` are clean.
    const lsCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginLs(lsCtx), 0);
    assert.deepEqual(lsCtx.stdout, [
      `@acme/geo@1.4.2 (${HOST_TARGET}) [ok]`,
      "sys-helper@0.2.0 (any) [ok]",
    ]);

    const verifyOkCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginVerify(verifyOkCtx), 0);
    assert.deepEqual(verifyOkCtx.stdout, [
      "ok       @acme/geo@1.4.2 (4 files)",
      "ok       sys-helper@0.2.0 (3 files)",
      "verified 2 plugins",
    ]);

    // 5. Tamper installed plugin files -> verify reports exact paths and exits 1.
    fs.writeFileSync(path.join(project, "plugins", "@acme", "geo", "index.js"), "// tampered\n");
    fs.unlinkSync(path.join(project, "plugins", "@acme", "geo", "lib", "libgeo.dylib"));
    fs.writeFileSync(path.join(project, "plugins", "@acme", "geo", "extra.js"), "// surprise\n");

    const verifyBadCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginVerify(verifyBadCtx), 1);
    assert.deepEqual(verifyBadCtx.stderr, [
      "DRIFT    @acme/geo@1.4.2:",
      "  missing:    lib/libgeo.dylib",
      "  modified:   index.js",
      "  unexpected: extra.js",
    ]);

    // 6. `tuckbox plugin ci` replays cleanly and repairs drifted files.
    const ciCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginCi(ciCtx), 0);
    assert.deepEqual(ciCtx.stdout, ["ci installed 2 plugins"]);
    assert.equal(pluginCommands.pluginVerify(makeCtx(project)), 0);

    // 7. Tampering the archive itself triggers ERR_PLUGIN_INTEGRITY in `ci`.
    const savedGeoBytes = fs.readFileSync(geoArc);
    fs.writeFileSync(geoArc, Buffer.concat([savedGeoBytes, Buffer.from("corrupt")]));
    assert.throws(() => pluginCommands.pluginCi(makeCtx(project)), {
      code: "ERR_PLUGIN_INTEGRITY",
    });
    fs.writeFileSync(geoArc, savedGeoBytes);

    // 8. Lock / declaration mismatch triggers ERR_PLUGIN_LOCK_MISMATCH in `ci`.
    const driftedSet = pluginLock.readPluginSet(project);
    delete driftedSet.plugins["sys-helper"];
    pluginLock.writePluginSet(project, driftedSet);
    assert.throws(() => pluginCommands.pluginCi(makeCtx(project)), {
      code: "ERR_PLUGIN_LOCK_MISMATCH",
    });
    // Restore declaration.
    driftedSet.plugins["sys-helper"] = { source: "./dist/sys-helper.tar.zst" };
    pluginLock.writePluginSet(project, driftedSet);

    // 9. Hand-vendored plugin cannot be deleted by `tuckbox plugin remove`.
    const vendoredDir = path.join(project, "plugins", "hand-vendored");
    fs.mkdirSync(vendoredDir, { recursive: true });
    fs.writeFileSync(path.join(vendoredDir, "index.js"), "module.exports = 1;\n");
    assert.throws(() => pluginCommands.pluginRemove(makeCtx(project), ["hand-vendored"]), {
      code: "ERR_PLUGIN_UNOWNED",
    });
    assert.ok(fs.existsSync(path.join(vendoredDir, "index.js")), "vendored plugin must survive");

    // 10. Removing managed scoped plugin deletes directory, cleans up empty @acme dir, updates lock.
    const rmCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginRemove(rmCtx, ["@acme/geo"]), 0);
    assert.deepEqual(rmCtx.stdout, ["removed @acme/geo"]);
    assert.equal(fs.existsSync(path.join(project, "plugins", "@acme", "geo")), false);
    assert.equal(fs.existsSync(path.join(project, "plugins", "@acme")), false);
    assert.equal(pluginLock.readPluginLock(project).plugins.length, 1);
    assert.equal(Object.keys(pluginLock.readPluginSet(project).plugins).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("malicious entry.dir in onde.plugins.lock is rejected and cannot delete or probe outside plugins/", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-traversal-"));
  try {
    const outside = path.join(tmp, "outside");
    const project = path.join(tmp, "a", "b", "project");
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(path.join(project, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(outside, "precious.txt"), "keep me");

    for (const badDir of [
      "../../outside",
      "../../../outside",
      outside,
      "plugins",
      "plugins/../outside",
      "plugins/other-plugin",
    ]) {
      const forgedEntry = {
        id: "demo",
        version: "1.0.0",
        target: "any",
        dir: badDir,
        source: "./demo.tar.zst",
        size: 10,
        sha256: "a".repeat(64),
        files: { "precious.txt": "b".repeat(64) },
      };

      fs.writeFileSync(
        path.join(project, "onde.plugins.lock"),
        JSON.stringify({ format: "onde-plugin-lock/1", plugins: [forgedEntry] }),
      );
      assert.throws(() => pluginLock.readPluginLock(project), {
        code: "ERR_PLUGIN_MANIFEST",
      });

      const forgedLock = { format: "onde-plugin-lock/1", plugins: [forgedEntry] };
      assert.throws(() => pluginStore.removeManagedPlugin(project, "demo", forgedLock), {
        code: "ERR_PLUGIN_MANIFEST",
      });
      assert.throws(() => pluginStore.verifyPluginEntry(project, forgedEntry), {
        code: "ERR_PLUGIN_MANIFEST",
      });
    }

    assert.equal(fs.readFileSync(path.join(outside, "precious.txt"), "utf8"), "keep me");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("corrupted store entry is verified and repaired instead of blindly reused", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-store-verify-"));
  try {
    const src = path.join(tmp, "src");
    const project = path.join(tmp, "project");
    const dist = path.join(project, "dist");
    fs.mkdirSync(dist, { recursive: true });

    writePluginFixture(
      src,
      { format: "onde-plugin/1", name: "clean-plugin", version: "1.0.0", target: "any" },
      { "index.js": "module.exports = 'original';\n" },
    );
    const arc = path.join(dist, "clean.tar.zst");
    const packed = pluginStore.packPlugin(src, { outPath: arc });

    assert.equal(pluginCommands.pluginAdd(makeCtx(project), [arc]), 0);
    // Poison the content-addressed store on disk.
    const storeIndex = path.join(project, ".tuckbox", "store", "plugins", packed.sha256, "index.js");
    fs.writeFileSync(storeIndex, "module.exports = 'POISONED';\n");

    // Replaying `plugin ci` must detect the corrupted store and repair both store and plugins/.
    assert.equal(pluginCommands.pluginCi(makeCtx(project)), 0);
    assert.equal(
      fs.readFileSync(path.join(project, "plugins", "clean-plugin", "index.js"), "utf8"),
      "module.exports = 'original';\n",
    );
    assert.equal(fs.readFileSync(storeIndex, "utf8"), "module.exports = 'original';\n");
    assert.equal(pluginCommands.pluginVerify(makeCtx(project)), 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("multi-ID pluginRemove validates all IDs before deleting any directory on disk", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-atomic-rm-"));
  try {
    const src = path.join(tmp, "src");
    const project = path.join(tmp, "project");
    const dist = path.join(project, "dist");
    fs.mkdirSync(dist, { recursive: true });

    writePluginFixture(
      src,
      { format: "onde-plugin/1", name: "managed-one", version: "1.0.0", target: "any" },
      { "index.js": "module.exports = 1;\n" },
    );
    const arc = path.join(dist, "managed.tar.zst");
    pluginStore.packPlugin(src, { outPath: arc });
    assert.equal(pluginCommands.pluginAdd(makeCtx(project), [arc]), 0);

    const vendoredDir = path.join(project, "plugins", "hand-vendored");
    fs.mkdirSync(vendoredDir, { recursive: true });
    fs.writeFileSync(path.join(vendoredDir, "index.js"), "module.exports = 2;\n");

    assert.throws(
      () => pluginCommands.pluginRemove(makeCtx(project), ["managed-one", "hand-vendored"]),
      { code: "ERR_PLUGIN_UNOWNED" },
    );

    // Managed plugin must NOT have been deleted before the error was thrown.
    assert.ok(fs.existsSync(path.join(project, "plugins", "managed-one", "index.js")));
    assert.ok(fs.existsSync(path.join(vendoredDir, "index.js")));
    assert.equal(pluginLock.readPluginLock(project).plugins.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("pluginAdd replaces one active store fingerprint per plugin ID", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-retain-"));
  try {
    const src = path.join(tmp, "src");
    const project = path.join(tmp, "project");
    const dist = path.join(project, "dist");
    fs.mkdirSync(dist, { recursive: true });
    const arc = path.join(dist, "retain.tar.zst");
    const manifest = {
      format: "onde-plugin/1",
      name: "retain-test",
      version: "1.0.0",
      target: "any",
    };
    const storeRoot = path.join(project, ".tuckbox", "store", "plugins");
    const storeFingerprints = () =>
      fs
        .readdirSync(storeRoot)
        .filter((name) => !name.startsWith("."))
        .sort();

    writePluginFixture(src, manifest, { "index.js": "module.exports = 'one';\n" });
    const first = pluginStore.packPlugin(src, { outPath: arc });
    const firstCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginAdd(firstCtx, [arc]), 0);
    assert.deepEqual(firstCtx.stdout, [
      "added retain-test@1.0.0 (any) -> plugins/retain-test",
    ]);
    assert.deepEqual(firstCtx.stderr, []);
    assert.deepEqual(storeFingerprints(), [first.sha256]);

    const sameCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginAdd(sameCtx, [arc]), 0);
    assert.deepEqual(sameCtx.stdout, [
      "skipped retain-test@1.0.0 (already installed)",
    ]);
    assert.deepEqual(sameCtx.stderr, []);
    assert.deepEqual(storeFingerprints(), [first.sha256]);

    writePluginFixture(src, manifest, { "index.js": "module.exports = 'two';\n" });
    const rebuilt = pluginStore.packPlugin(src, { outPath: arc });
    const rebuiltCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginAdd(rebuiltCtx, [arc]), 0);
    assert.deepEqual(rebuiltCtx.stdout, [
      "added retain-test@1.0.0 (any) -> plugins/retain-test",
    ]);
    assert.equal(rebuiltCtx.stderr.length, 1);
    assert.match(rebuiltCtx.stderr[0], /different fingerprint/);
    assert.deepEqual(storeFingerprints(), [rebuilt.sha256]);
    assert.equal(
      pluginLock.readPluginLock(project).plugins[0].sha256,
      rebuilt.sha256,
    );

    writePluginFixture(
      src,
      { ...manifest, version: "1.1.0" },
      { "index.js": "module.exports = 'three';\n" },
    );
    const newer = pluginStore.packPlugin(src, { outPath: arc });
    const newerCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginAdd(newerCtx, [arc]), 0);
    assert.deepEqual(newerCtx.stdout, [
      "updated retain-test from 1.0.0 to 1.1.0 (any) -> plugins/retain-test",
    ]);
    assert.deepEqual(newerCtx.stderr, []);
    assert.deepEqual(storeFingerprints(), [newer.sha256]);
    assert.equal(pluginLock.readPluginLock(project).plugins[0].version, "1.1.0");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check("pluginLs marks plugins shadowed by ONDE_PLUGIN_PATH", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tuckbox-plugin-ls-shadow-"));
  const prevEnv = process.env.ONDE_PLUGIN_PATH;
  try {
    const src = path.join(tmp, "src");
    const project = path.join(tmp, "project");
    const envRoot = path.join(tmp, "env-plugins");
    const dist = path.join(project, "dist");
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(path.join(envRoot, "@acme", "shadowed"), { recursive: true });
    fs.mkdirSync(path.join(envRoot, "vendored-shadowed"), { recursive: true });

    writePluginFixture(
      src,
      { format: "onde-plugin/1", name: "@acme/shadowed", version: "1.0.0", target: "any" },
      { "index.js": "module.exports = 1;\n" },
    );
    const arc = path.join(dist, "shadowed.tar.zst");
    pluginStore.packPlugin(src, { outPath: arc });
    assert.equal(pluginCommands.pluginAdd(makeCtx(project), [arc]), 0);

    fs.mkdirSync(path.join(project, "plugins", "vendored-shadowed"), { recursive: true });
    fs.writeFileSync(path.join(project, "plugins", "vendored-shadowed", "index.js"), "module.exports = 1;\n");

    process.env.ONDE_PLUGIN_PATH = envRoot;
    const lsCtx = makeCtx(project);
    assert.equal(pluginCommands.pluginLs(lsCtx), 0);
    assert.deepEqual(lsCtx.stdout, [
      "@acme/shadowed@1.0.0 (any) [ok] [shadowed]",
      "vendored-shadowed@unversioned (unknown) [vendored] [shadowed]",
    ]);
  } finally {
    if (prevEnv === undefined) {
      delete process.env.ONDE_PLUGIN_PATH;
    } else {
      process.env.ONDE_PLUGIN_PATH = prevEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(`plugin-lifecycle: ${passed} passed`);
