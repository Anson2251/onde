"use strict";

// Dual-runtime tests for `plugin-manifest` (runs identically under node and onde).

const assert = require("node:assert/strict");
const { pluginManifest } = require("../dist");
const { validatePluginManifest, isValidPluginName, hasNativeBinaryExtension, SDK_TARGETS } =
  pluginManifest;

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

check("8 SDK targets are defined", () => {
  assert.equal(SDK_TARGETS.length, 8);
  assert.ok(SDK_TARGETS.includes("aarch64-apple-darwin"));
  assert.ok(SDK_TARGETS.includes("x86_64-unknown-linux-gnu"));
  assert.ok(SDK_TARGETS.includes("x86_64-pc-windows-msvc"));
});

check("valid plugin name grammar", () => {
  assert.equal(isValidPluginName("geo"), true);
  assert.equal(isValidPluginName("@acme/geo"), true);
  assert.equal(isValidPluginName("@acme/geo-2.0_beta"), true);
  assert.equal(isValidPluginName(""), false);
  assert.equal(isValidPluginName("@acme/geo/extra"), false);
  assert.equal(isValidPluginName("../escape"), false);
  assert.equal(isValidPluginName("Upper"), false);
});

check("native binary extension detection", () => {
  assert.equal(hasNativeBinaryExtension("lib/libgeo.dylib"), true);
  assert.equal(hasNativeBinaryExtension("lib/libgeo.so"), true);
  assert.equal(hasNativeBinaryExtension("lib/libgeo.so.1.2"), true);
  assert.equal(hasNativeBinaryExtension("lib/geo.dll"), true);
  assert.equal(hasNativeBinaryExtension("index.js"), false);
  assert.equal(hasNativeBinaryExtension("lib/mod.wasm"), false);
});

check("accepts valid native manifest", () => {
  const manifest = validatePluginManifest(
    {
      format: "onde-plugin/1",
      name: "@acme/geo",
      version: "1.2.0",
      target: "aarch64-apple-darwin",
      engines: { onde: ">=0.1.0" },
      artifacts: { native: { dylib: "lib/libgeo.dylib" } },
    },
    { name: "@acme/geo", version: "1.2.0" },
    ["onde.plugin.json", "package.json", "index.js", "lib/libgeo.dylib"],
    { hostTarget: "aarch64-apple-darwin", runtimeVersion: "0.1.0" },
  );
  assert.equal(manifest.name, "@acme/geo");
  assert.equal(manifest.target, "aarch64-apple-darwin");
  assert.equal(manifest.artifacts.native.dylib, "lib/libgeo.dylib");
});

check("accepts valid target:any manifest without native binaries", () => {
  const manifest = validatePluginManifest(
    {
      format: "onde-plugin/1",
      name: "sys-curl",
      version: "0.3.1",
      target: "any",
    },
    { name: "sys-curl", version: "0.3.1" },
    ["onde.plugin.json", "package.json", "index.js"],
    { hostTarget: "x86_64-unknown-linux-gnu" },
  );
  assert.equal(manifest.target, "any");
});

check("rejects unknown format with ERR_PLUGIN_FORMAT", () => {
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/99", name: "a", version: "1.0.0", target: "any" },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
      ),
    { code: "ERR_PLUGIN_FORMAT" },
  );
});

check("rejects name/version disagreement and missing artifact with ERR_PLUGIN_MANIFEST", () => {
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/1", name: "a", version: "1.0.0", target: "any" },
        { name: "b", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
      ),
    { code: "ERR_PLUGIN_MANIFEST" },
  );
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/1", name: "a", version: "1.0.0", target: "any" },
        { name: "a", version: "2.0.0" },
        ["onde.plugin.json", "package.json"],
      ),
    { code: "ERR_PLUGIN_MANIFEST" },
  );
  assert.throws(
    () =>
      validatePluginManifest(
        {
          format: "onde-plugin/1",
          name: "a",
          version: "1.0.0",
          target: "aarch64-apple-darwin",
          artifacts: { native: { dylib: "lib/missing.dylib" } },
        },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
      ),
    { code: "ERR_PLUGIN_MANIFEST" },
  );
});

check("rejects bad targets, host mismatch, and target:any with native binaries", () => {
  // Near-miss spelling
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/1", name: "a", version: "1.0.0", target: "arm64-apple-darwin" },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
      ),
    { code: "ERR_PLUGIN_TARGET" },
  );
  // Host mismatch
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/1", name: "a", version: "1.0.0", target: "x86_64-unknown-linux-gnu" },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
        { hostTarget: "aarch64-apple-darwin" },
      ),
    { code: "ERR_PLUGIN_TARGET" },
  );
  // target:"any" with artifacts.native
  assert.throws(
    () =>
      validatePluginManifest(
        {
          format: "onde-plugin/1",
          name: "a",
          version: "1.0.0",
          target: "any",
          artifacts: { native: { dylib: "lib/a.dylib" } },
        },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json", "lib/a.dylib"],
      ),
    { code: "ERR_PLUGIN_TARGET" },
  );
  // target:"any" with an undeclared .so binary in archive
  assert.throws(
    () =>
      validatePluginManifest(
        { format: "onde-plugin/1", name: "a", version: "1.0.0", target: "any" },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json", "lib/hidden.so"],
      ),
    { code: "ERR_PLUGIN_TARGET" },
  );
});

check("enforces engines.onde and allows ignoreEngines override", () => {
  assert.throws(
    () =>
      validatePluginManifest(
        {
          format: "onde-plugin/1",
          name: "a",
          version: "1.0.0",
          target: "any",
          engines: { onde: ">=2.0.0" },
        },
        { name: "a", version: "1.0.0" },
        ["onde.plugin.json", "package.json"],
        { runtimeVersion: "0.1.0" },
      ),
    { code: "ERR_PLUGIN_ENGINE" },
  );
  const ok = validatePluginManifest(
    {
      format: "onde-plugin/1",
      name: "a",
      version: "1.0.0",
      target: "any",
      engines: { onde: ">=2.0.0" },
    },
    { name: "a", version: "1.0.0" },
    ["onde.plugin.json", "package.json"],
    { runtimeVersion: "0.1.0", ignoreEngines: true },
  );
  assert.equal(ok.engines.onde, ">=2.0.0");
});

console.log(`plugin-manifest: ${passed} passed`);
