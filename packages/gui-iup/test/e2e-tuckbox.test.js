"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const pkgRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const ondeBin = path.resolve(process.env.ONDE || path.join(repoRoot, "target", "release", "onde"));
const tuckboxBin = path.join(repoRoot, "tuckbox", "bin", "tuckbox.js");
const packScript = path.join(pkgRoot, "scripts", "pack.sh");

function runProc(cmd, args, opts = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, {
            env: { ...process.env, ...opts.env },
            cwd: opts.cwd,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
            stderr += String(chunk);
        });
        child.on("error", reject);
        child.on("close", (status) => {
            resolve({ status, stdout, stderr });
        });
    });
}

async function main() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "onde-gui-e2e-"));
    try {
        const archivePath = path.join(tmp, "gui-iup.tar.zst");
        const packRes = await runProc(packScript, ["--out", archivePath], {
            env: { ONDE: ondeBin },
        });
        assert.strictEqual(
            packRes.status,
            0,
            `pack.sh failed:\n${packRes.stdout}\n${packRes.stderr}`,
        );
        assert.ok(fs.existsSync(archivePath), "pack.sh did not produce archive");

        const projDir = path.join(tmp, "app");
        fs.mkdirSync(projDir, { recursive: true });
        fs.writeFileSync(
            path.join(projDir, "package.json"),
            JSON.stringify({ name: "gui-e2e-app", version: "1.0.0" }, null, 2) + "\n",
        );

        // Install, verify, and list via tuckbox plugin under onde.
        for (const cmd of [
            [tuckboxBin, "plugin", "add", archivePath],
            [tuckboxBin, "plugin", "verify"],
            [tuckboxBin, "plugin", "ls"],
        ]) {
            const res = await runProc(ondeBin, cmd, { cwd: projDir });
            assert.strictEqual(
                res.status,
                0,
                `tuckbox ${cmd.slice(1).join(" ")} failed:\n${res.stdout}\n${res.stderr}`,
            );
        }

        // 1. CJS require("onde:plugin/@onde/gui-iup") + manifest resolution + timer run
        const cjsFile = path.join(projDir, "main.js");
        fs.writeFileSync(
            cjsFile,
            `
"use strict";
const assert = require("assert");
const path = require("path");
const plugin = require("onde:plugin");
const gui = require("onde:plugin/@onde/gui-iup");

const manifest = plugin.manifest("@onde/gui-iup");
assert.strictEqual(manifest.name, "@onde/gui-iup");
assert.strictEqual(manifest.artifacts.native.dylib, "lib/libonde_gui.dylib");
const expectedLib = path.join(plugin.resolve("@onde/gui-iup"), manifest.artifacts.native.dylib);
assert.strictEqual(gui.diagnostics.libPath, expectedLib);

let fired = 0;
const t = gui.timer(20, () => {
    fired += 1;
    if (fired >= 2) {
        t.set("RUN", false);
        t.destroy();
        gui.quit(0);
    }
});
gui.run({ handleSignals: false }).then((code) => {
    assert.strictEqual(code, 0);
    assert.ok(fired >= 2);
    console.log("CJS_OK", gui.version());
    process.exit(0);
});
`,
        );

        const cjsRes = await runProc(ondeBin, [cjsFile], { cwd: projDir });
        assert.strictEqual(cjsRes.status, 0, `CJS e2e failed:\n${cjsRes.stdout}\n${cjsRes.stderr}`);
        assert.ok(cjsRes.stdout.includes("CJS_OK 4."), `unexpected CJS output: ${cjsRes.stdout}`);

        // 2. ESM import("onde:plugin/@onde/gui-iup") + bare/scoped fallback ("gui-iup", "@onde/gui-iup")
        const esmFile = path.join(projDir, "main.mjs");
        fs.writeFileSync(
            esmFile,
            `
import assert from "assert";
import gui from "onde:plugin/@onde/gui-iup";
import guiShort from "gui-iup";
import guiScoped from "@onde/gui-iup";
assert.strictEqual(guiShort, gui);
assert.strictEqual(guiScoped, gui);
gui.open();
assert.ok(gui.version().startsWith("4."));
const lbl = gui.label("esm");
assert.strictEqual(lbl.title, "esm");
gui.close();
console.log("ESM_OK");
`,
        );

        const esmRes = await runProc(ondeBin, [esmFile], { cwd: projDir });
        assert.strictEqual(esmRes.status, 0, `ESM e2e failed:\n${esmRes.stdout}\n${esmRes.stderr}`);
        assert.ok(esmRes.stdout.includes("ESM_OK"), `unexpected ESM output: ${esmRes.stdout}`);

        // 3. Permission gate: denied without --allow-ffi, allowed with --allow-ffi
        const realProj = fs.realpathSync(projDir);
        const deniedRes = await runProc(
            ondeBin,
            ["--permission", `--allow-fs-read=${realProj}`, cjsFile],
            { cwd: projDir },
        );
        assert.notStrictEqual(
            deniedRes.status,
            0,
            "expected permission denial without --allow-ffi",
        );
        assert.ok(
            (deniedRes.stderr + deniedRes.stdout).includes("ERR_ACCESS_DENIED") ||
                (deniedRes.stderr + deniedRes.stdout).includes("ffi"),
            `expected ERR_ACCESS_DENIED, got:\n${deniedRes.stdout}\n${deniedRes.stderr}`,
        );

        const allowedRes = await runProc(
            ondeBin,
            ["--permission", `--allow-fs-read=${realProj}`, "--allow-ffi", cjsFile],
            { cwd: projDir },
        );
        assert.strictEqual(
            allowedRes.status,
            0,
            `expected success with --allow-ffi:\n${allowedRes.stdout}\n${allowedRes.stderr}`,
        );

        console.log("e2e-tuckbox.test.js: PASS");
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
