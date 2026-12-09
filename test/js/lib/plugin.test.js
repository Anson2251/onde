"use strict";

// Self-check for `onde:plugin` and `onde:plugin/<id>` resolution (ADR-0012 §3.1, §3.2).
// Skips under plain node.

if (typeof globalThis.__ln_host !== "object") {
    console.log("skip: onde host unavailable");
    process.exit(0);
}

const assert = require("assert");
const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const plugin = require("onde:plugin");

let passed = 0;
let failed = 0;
const failures = [];
const queue = [];

function test(name, fn) {
    queue.push({ name, fn });
}

function execOnde(args, env) {
    return new Promise((resolve, reject) => {
        cp.execFile(process.execPath, args, { encoding: "utf8", env }, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(`${error.message}\nstdout: ${stdout}\nstderr: ${stderr}`));
                return;
            }
            resolve(stdout);
        });
    });
}

test("onde:plugin is not reachable as bare plugin or node:plugin", () => {
    assert.throws(() => require("plugin"), { code: "MODULE_NOT_FOUND" });
    assert.throws(() => require("node:plugin"), { code: "ERR_UNKNOWN_BUILTIN_MODULE" });
    assert.strictEqual(require.resolve("onde:plugin"), "onde:plugin");
    assert.strictEqual(require.resolve.paths("onde:plugin"), null);
    assert(Array.isArray(plugin.roots()));
    assert(Object.isFrozen(plugin.roots()));
});

test("onde:plugin/<id> resolution, introspection, shadowing, target/engine reasons, and permissions", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "onde-plugin-test-"));
    try {
        const envRoot = path.join(tmp, "env-plugins");
        const proj = path.join(tmp, "proj");
        const projPlugins = path.join(proj, "plugins");
        fs.mkdirSync(path.join(envRoot, "@acme", "geo"), { recursive: true });
        fs.mkdirSync(path.join(projPlugins, "@acme", "geo"), { recursive: true });
        fs.mkdirSync(path.join(projPlugins, "plain"), { recursive: true });
        fs.mkdirSync(path.join(projPlugins, "wrong-target"), { recursive: true });
        fs.mkdirSync(path.join(projPlugins, "future-engine"), { recursive: true });
        fs.mkdirSync(path.join(proj, "sub"), { recursive: true });

        fs.writeFileSync(
            path.join(proj, "onde.plugins.json"),
            JSON.stringify({ format: "onde-plugin-set/1", plugins: {} }),
        );

        // Shadowing plugin in ONDE_PLUGIN_PATH wins over project copy.
        fs.writeFileSync(
            path.join(envRoot, "@acme", "geo", "onde.plugin.json"),
            JSON.stringify({
                format: "onde-plugin/1",
                name: "@acme/geo",
                version: "2.0.0",
                target: "any",
            }),
        );
        fs.writeFileSync(
            path.join(envRoot, "@acme", "geo", "package.json"),
            JSON.stringify({ name: "@acme/geo", version: "2.0.0", main: "index.js" }),
        );
        fs.writeFileSync(
            path.join(envRoot, "@acme", "geo", "index.js"),
            "const p = require('onde:plugin'); module.exports = { from: 'env', dir: p.resolve('@acme/geo') };\n",
        );

        // Project copy (will be shadowed by envRoot).
        fs.writeFileSync(
            path.join(projPlugins, "@acme", "geo", "onde.plugin.json"),
            JSON.stringify({
                format: "onde-plugin/1",
                name: "@acme/geo",
                version: "1.0.0",
                target: "any",
            }),
        );
        fs.writeFileSync(
            path.join(projPlugins, "@acme", "geo", "index.js"),
            "module.exports = { from: 'proj' };\n",
        );

        // Option C: manifest-less plugin directory.
        fs.writeFileSync(
            path.join(projPlugins, "plain", "index.js"),
            "module.exports = { plain: 42 };\n",
        );

        // Wrong target plugin.
        fs.writeFileSync(
            path.join(projPlugins, "wrong-target", "onde.plugin.json"),
            JSON.stringify({
                format: "onde-plugin/1",
                name: "wrong-target",
                version: "1.0.0",
                target: "x86_64-pc-windows-msvc",
            }),
        );

        // Incompatible engine plugin.
        fs.writeFileSync(
            path.join(projPlugins, "future-engine", "onde.plugin.json"),
            JSON.stringify({
                format: "onde-plugin/1",
                name: "future-engine",
                version: "1.0.0",
                target: "any",
                engines: { onde: ">=99.0.0" },
            }),
        );

        // App located in a nested subdir `proj/sub/app.js`.
        const appPath = path.join(proj, "sub", "app.js");
        fs.writeFileSync(
            appPath,
            `
const assert = require("assert");
const plugin = require("onde:plugin");

const geo = require("onde:plugin/@acme/geo");
assert.strictEqual(geo.from, "env");
assert.strictEqual(geo.dir, plugin.resolve("@acme/geo"));
assert.strictEqual(plugin.manifest("@acme/geo").version, "2.0.0");

const plain = require("onde:plugin/plain");
assert.strictEqual(plain.plain, 42);
assert.strictEqual(plugin.manifest("plain"), null);

const resolvedFile = require.resolve("onde:plugin/@acme/geo");
assert(resolvedFile.endsWith("index.js"));
const searchPaths = require.resolve.paths("onde:plugin/@acme/geo");
assert(Array.isArray(searchPaths) && searchPaths.length >= 2);

const records = plugin.list();
const envGeo = records.find((r) => r.id === "@acme/geo" && r.active);
const projGeo = records.find((r) => r.id === "@acme/geo" && !r.active);
assert(envGeo && envGeo.usable === true && envGeo.reason === null);
assert(projGeo && projGeo.usable === false && projGeo.reason === "shadowed");

const wrong = records.find((r) => r.id === "wrong-target");
assert(wrong && wrong.usable === false && wrong.reason === "target");

const future = records.find((r) => r.id === "future-engine");
assert(future && future.usable === false && future.reason === "engine");

assert.throws(() => plugin.manifest("missing"), { code: "ERR_PLUGIN_NOT_FOUND" });
assert.throws(() => plugin.resolve("missing"), { code: "ERR_PLUGIN_NOT_FOUND" });
assert.throws(() => require("onde:plugin/missing"), { code: "ERR_MODULE_NOT_FOUND" });
assert.throws(() => require("onde:plugin/@acme/geo/extra"), { code: "ERR_INVALID_MODULE_SPECIFIER" });

console.log("nested-app-ok");
`,
        );

        const out = await execOnde([appPath], { ...process.env, ONDE_PLUGIN_PATH: envRoot });
        assert.strictEqual(out.trim(), "nested-app-ok");

        // ESM import of plugin works too.
        const esmPath = path.join(proj, "sub", "esm.mjs");
        fs.writeFileSync(
            esmPath,
            `
import geo from "onde:plugin/@acme/geo";
import plugin from "onde:plugin";
if (geo.from !== "env" || plugin.manifest("@acme/geo").version !== "2.0.0") {
    throw new Error("esm plugin check failed");
}
console.log("esm-ok");
`,
        );
        const esmOut = await execOnde([esmPath], { ...process.env, ONDE_PLUGIN_PATH: envRoot });
        assert.strictEqual(esmOut.trim(), "esm-ok");

        // Under `--permission` granting only envRoot (not projPlugins), `roots()` reports an error
        // on the denied root instead of throwing and still lists envRoot's plugins.
        const permApp = path.join(proj, "sub", "perm.js");
        fs.writeFileSync(
            permApp,
            `
const assert = require("assert");
const plugin = require("onde:plugin");
const roots = plugin.roots();
const denied = roots.find((r) => r.dir.endsWith("plugins") && !r.dir.endsWith("env-plugins") && !r.builtin);
assert(denied && denied.error === "ERR_ACCESS_DENIED", JSON.stringify(roots));
const list = plugin.list();
assert(list.some((r) => r.id === "@acme/geo" && r.usable));
assert(!list.some((r) => r.id === "plain"));
console.log("perm-ok");
`,
        );
        const permOut = await execOnde(["--permission", `--allow-fs-read=${envRoot}`, permApp], {
            ...process.env,
            ONDE_PLUGIN_PATH: envRoot,
        });
        assert.strictEqual(permOut.trim(), "perm-ok");
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

(async () => {
    for (const item of queue) {
        try {
            await item.fn();
            passed += 1;
        } catch (error) {
            failed += 1;
            failures.push(`${item.name}: ${error && error.stack ? error.stack : error}`);
        }
    }
    console.log(`plugin: ${passed} passed, ${failed} failed`);
    for (const msg of failures) console.log(`  FAIL ${msg}`);
    process.exitCode = failed === 0 ? 0 : 1;
})();
