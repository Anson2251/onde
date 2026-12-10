//! The acceptance test for the whole feature: build an app, delete its sources, run the binary.
//!
//! `ondec` is driven exactly as a user drives it — the real binary, a real project directory, a
//! real `cc` — and the result is executed after the project **and** the SDK copy it was built
//! against are gone. That is the promise of a standalone build: the executable does not need the
//! source tree, the SDK, or the build tool at run time.
//!
//! The SDK has to come from somewhere, and building a static archive from inside a test would
//! mean invoking cargo recursively. So the test stages an SDK from a prebuilt archive:
//!
//! ```console
//! cargo build --release -p ln-embed
//! cargo test -p ondec --test e2e          # finds target/release/libonde.a
//! # or point it at one:
//! ONDE_E2E_ARCHIVE=/path/to/libonde.a cargo test -p ondec --test e2e
//! ```
//!
//! Without an archive the tests skip (with a message), so a plain `cargo test` stays fast.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use ondec::target::Target;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("the workspace root")
}

/// The prebuilt static archive to stage an SDK from.
fn archive() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("ONDE_E2E_ARCHIVE") {
        let path = PathBuf::from(path);
        return path.is_file().then_some(path);
    }
    let path = repo_root().join("target/release/libonde.a");
    path.is_file().then_some(path)
}

/// A staged SDK: a temporary directory with `onde.h` and `libonde-<host>.a`.
struct Sdk {
    dir: tempfile::TempDir,
}

impl Sdk {
    fn stage() -> Option<Sdk> {
        let archive = match archive() {
            Some(archive) => archive,
            None => {
                eprintln!(
                    "skipping: no static archive; run `cargo build --release -p ln-embed` first \
                     or set ONDE_E2E_ARCHIVE"
                );
                return None;
            }
        };
        let host = Target::host().expect("a supported host");
        let dir = tempfile::tempdir().expect("tempdir");
        fs::copy(
            repo_root().join("crates/ln-embed/include/onde.h"),
            dir.path().join("onde.h"),
        )
        .expect("copy onde.h");
        fs::copy(&archive, dir.path().join(host.archive_name())).expect("copy the archive");
        Some(Sdk { dir })
    }

    fn path(&self) -> &Path {
        self.dir.path()
    }
}

fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    for (path, contents) in files {
        let full = dir.path().join(path);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).expect("create dir");
        }
        fs::write(full, contents).expect("write fixture");
    }
    dir
}

fn ondec() -> Command {
    Command::new(env!("CARGO_BIN_EXE_ondec"))
}

fn build(sdk: &Sdk, project: &Path, entry: &str, output: &Path, extra: &[&str]) -> Output {
    let mut command = ondec();
    command
        .arg("build")
        .arg(project.join(entry))
        .args(["--sdk", &sdk.path().display().to_string()])
        .args(["-o", &output.display().to_string()])
        .args(extra);
    command.output().expect("run ondec")
}

fn assert_success(output: &Output, what: &str) {
    assert!(
        output.status.success(),
        "{what} failed\nstdout: {}\nstderr: {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn run(binary: &Path, args: &[&str]) -> Output {
    Command::new(binary)
        .args(args)
        .output()
        .expect("run the built app")
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n")
}

#[test]
fn builds_a_runnable_esm_app() {
    let Some(sdk) = Sdk::stage() else { return };
    let project = project(&[
        ("package.json", r#"{"name":"app","type":"module"}"#),
        (
            "src/main.js",
            "import { greet } from './lib/greet.js';\n\
             import { join } from 'node:path';\n\
             console.log(greet(join('payload', 'standalone')));\n\
             console.log(JSON.stringify(process.argv));\n\
             process.exitCode = process.argv.length - 2;\n",
        ),
        (
            "src/lib/greet.js",
            "export const greet = (where) => `hello from ${where}`;\n",
        ),
    ]);
    let out = tempfile::tempdir().expect("tempdir");
    let binary = out.path().join("app");
    let built = build(&sdk, project.path(), "src/main.js", &binary, &["-v"]);
    assert_success(&built, "ondec build");

    // Delete the project and the SDK: the executable must not need either.
    drop(project);
    drop(sdk);

    let output = run(&binary, &["one", "two"]);
    assert_eq!(
        output.status.code(),
        Some(2),
        "exit code is argv.length - 2"
    );
    let text = stdout(&output);
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[0], "hello from payload/standalone");
    assert_eq!(
        lines[1],
        format!(
            r#"["{}","{}","one","two"]"#,
            binary.display(),
            binary.display()
        ),
        "Node's single-executable argv shape: exec, exec, then user arguments"
    );
}

#[test]
fn builds_a_runnable_commonjs_app() {
    let Some(sdk) = Sdk::stage() else { return };
    let project = project(&[
        ("package.json", r#"{"name":"app","type":"commonjs"}"#),
        (
            "main.cjs",
            "const { greet } = require('./greet.cjs');\n\
             function main() {\n\
                 console.log(greet(__dirname));\n\
                 console.log(greet(__filename));\n\
             }\n\
             if (require.main === module) main();\n",
        ),
        (
            "greet.cjs",
            "exports.greet = (where) => 'cjs sees ' + where;\n",
        ),
    ]);
    let out = tempfile::tempdir().expect("tempdir");
    let binary = out.path().join("app");
    let built = build(&sdk, project.path(), "main.cjs", &binary, &[]);
    assert_success(&built, "ondec build");

    let output = run(&binary, &[]);
    assert_eq!(
        stdout(&output),
        "cjs sees .\ncjs sees main.js\n",
        "ambient paths come from the payload keys"
    );
}

#[test]
fn section_embedding_and_compression_still_run() {
    let Some(sdk) = Sdk::stage() else { return };
    let project = project(&[
        ("package.json", r#"{"name":"app","type":"module"}"#),
        ("main.js", "console.log('variants ok');\n"),
    ]);

    let out = tempfile::tempdir().expect("tempdir");
    for (name, extra) in [
        ("section", vec!["--embed", "section"]),
        ("compressed", vec!["--compress"]),
        ("compressed-zlib", vec!["--compress", "zlib"]),
        ("source", vec!["--no-bytecode"]),
        ("stripped", vec!["--strip-source"]),
    ] {
        let binary = out.path().join(name);
        let built = build(&sdk, project.path(), "main.js", &binary, &extra);
        assert_success(&built, name);
        let output = run(&binary, &[]);
        assert_eq!(stdout(&output), "variants ok\n", "{name}");
    }
}

#[test]
fn a_missing_source_module_fails_the_build_before_writing_anything() {
    let Some(sdk) = Sdk::stage() else { return };
    let project = project(&[
        ("package.json", r#"{"name":"app","type":"module"}"#),
        ("main.js", "import './nope.js';\n"),
    ]);
    let out = tempfile::tempdir().expect("tempdir");
    let binary = out.path().join("app");
    let built = build(&sdk, project.path(), "main.js", &binary, &[]);
    assert!(!built.status.success(), "the bundler must reject it");
    assert!(!binary.exists(), "nothing may be written on a failed build");
}

#[test]
fn print_command_describes_the_link_without_running_it() {
    let Some(sdk) = Sdk::stage() else { return };
    let project = project(&[
        ("package.json", r#"{"name":"app","type":"module"}"#),
        ("main.js", "export {};\n"),
    ]);
    let out = tempfile::tempdir().expect("tempdir");
    let binary = out.path().join("app");
    let built = build(
        &sdk,
        project.path(),
        "main.js",
        &binary,
        &["--print-command"],
    );
    assert_success(&built, "--print-command");

    let text = stdout(&built);
    assert!(text.contains("app.c"), "{text}");
    assert!(
        text.contains(&Target::host().unwrap().archive_name()),
        "{text}"
    );
    assert!(!binary.exists(), "--print-command must not link");
}

fn bundle_cmd(sdk: &Sdk, project: &Path, entry: &str, output: &Path, extra: &[&str]) -> Output {
    let mut command = ondec();
    command
        .arg("bundle")
        .arg(project.join(entry))
        .args(["--sdk", &sdk.path().display().to_string()])
        .args(["-o", &output.display().to_string()])
        .args(extra);
    command.output().expect("run ondec bundle")
}

fn plugin_project() -> tempfile::TempDir {
    let host = Target::host().unwrap();
    let manifest = format!(
        r#"{{"format":"onde-plugin/1","name":"@acme/greet","version":"0.1.0","target":"{}","artifacts":{{"wasm":{{"module":"bin/hello.wasm"}}}}}}"#,
        host.tuple
    );
    project(&[
        ("package.json", r#"{"name":"demo","type":"commonjs"}"#),
        (
            "onde.plugins.json",
            r#"{"format":"onde-plugin-set/1","plugins":{"@acme/greet":"0.1.0"}}"#,
        ),
        (
            "main.js",
            "const greet = require('greet');\nconsole.log(greet.hello());\n",
        ),
        ("plugins/@acme/greet/onde.plugin.json", &manifest),
        (
            "plugins/@acme/greet/package.json",
            r#"{"name":"@acme/greet","version":"0.1.0","main":"index.js"}"#,
        ),
        ("plugins/@acme/greet/bin/hello.wasm", "WASM_BYTES"),
        (
            "plugins/@acme/greet/index.js",
            "const fs = require('node:fs');\n\
             const path = require('node:path');\n\
             const plugin = require('onde:plugin');\n\
             exports.hello = () => {\n\
               const dir = plugin.resolve('@acme/greet');\n\
               const m = plugin.manifest('@acme/greet');\n\
               const data = fs.readFileSync(path.join(dir, m.artifacts.wasm.module), 'utf8');\n\
               return `${m.name}:${data}`;\n\
             };\n",
        ),
    ])
}

#[test]
fn build_with_bundle_plugins_stages_binary_only_and_runs_standalone() {
    let Some(sdk) = Sdk::stage() else { return };
    let proj = plugin_project();
    let out = tempfile::tempdir().expect("tempdir");
    let binary = out.path().join("demo");

    let built = build(&sdk, proj.path(), "main.js", &binary, &["--bundle-plugins"]);
    assert_success(&built, "ondec build --bundle-plugins");

    // Binary-only staging: manifest + declared artifact only, zero JS files.
    let staged_plugin = out.path().join("onde-plugins/@acme/greet");
    assert!(staged_plugin.join("onde.plugin.json").is_file());
    assert!(staged_plugin.join("bin/hello.wasm").is_file());
    assert!(!staged_plugin.join("index.js").exists());
    assert!(!staged_plugin.join("package.json").exists());

    drop(proj);
    drop(sdk);

    let output = run(&binary, &[]);
    assert_success(&output, "run compiled plugin app");
    assert_eq!(stdout(&output), "@acme/greet:WASM_BYTES\n");
}

#[test]
fn bundle_dir_zip_and_no_bundle_plugins_work_standalone() {
    let Some(sdk) = Sdk::stage() else { return };
    let proj = plugin_project();
    let out = tempfile::tempdir().expect("tempdir");

    // 1. Portable directory bundle (default: JS glue bundled, binary-only staging).
    let dir_out = out.path().join("demo-dir");
    let built = bundle_cmd(&sdk, proj.path(), "main.js", &dir_out, &["--name", "demo"]);
    assert_success(&built, "ondec bundle dir");
    assert!(!dir_out.join("onde-plugins/@acme/greet/index.js").exists());

    // 2. ZIP archive bundle (auto-detected from .zip suffix).
    let zip_out = out.path().join("demo.zip");
    let built_zip = bundle_cmd(&sdk, proj.path(), "main.js", &zip_out, &[]);
    assert_success(&built_zip, "ondec bundle zip");
    assert!(zip_out.is_file());

    // 3. Opt-out --no-bundle-plugins: full plugin directory staged on disk.
    let full_out = out.path().join("demo-full");
    let built_full = bundle_cmd(
        &sdk,
        proj.path(),
        "main.js",
        &full_out,
        &["--no-bundle-plugins", "--name", "demo"],
    );
    assert_success(&built_full, "ondec bundle --no-bundle-plugins");
    assert!(full_out.join("onde-plugins/@acme/greet/index.js").is_file());

    #[cfg(target_os = "macos")]
    let app_out = {
        let app_out = out.path().join("Demo.app");
        let built_app = bundle_cmd(
            &sdk,
            proj.path(),
            "main.js",
            &app_out,
            &["--sign", "codesign:-"],
        );
        assert_success(&built_app, "ondec bundle .app");
        assert!(app_out.join("Contents/Info.plist").is_file());
        assert!(app_out
            .join("Contents/Resources/onde-plugins/@acme/greet/bin/hello.wasm")
            .is_file());
        assert!(!app_out
            .join("Contents/Resources/onde-plugins/@acme/greet/index.js")
            .exists());
        let verify = Command::new("codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(&app_out)
            .output()
            .expect("codesign verify");
        assert_success(&verify, "codesign --verify --deep --strict");
        app_out
    };

    // Delete project and SDK before running any bundled binary.
    drop(proj);
    drop(sdk);

    let dir_run = run(&dir_out.join("demo"), &[]);
    assert_success(&dir_run, "run dir bundle");
    assert_eq!(stdout(&dir_run), "@acme/greet:WASM_BYTES\n");

    let full_run = run(&full_out.join("demo"), &[]);
    assert_success(&full_run, "run --no-bundle-plugins bundle");
    assert_eq!(stdout(&full_run), "@acme/greet:WASM_BYTES\n");

    #[cfg(target_os = "macos")]
    {
        let app_run = run(&app_out.join("Contents/MacOS/Demo"), &[]);
        assert_success(&app_run, "run macOS .app bundle");
        assert_eq!(stdout(&app_run), "@acme/greet:WASM_BYTES\n");
    }
}

#[test]
fn bundle_rejects_mismatched_plugin_target_at_build_time() {
    let Some(sdk) = Sdk::stage() else { return };
    let proj = project(&[
        ("package.json", r#"{"name":"demo","type":"commonjs"}"#),
        (
            "onde.plugins.json",
            r#"{"format":"onde-plugin-set/1","plugins":{"@acme/wrong":"0.1.0"}}"#,
        ),
        ("main.js", "console.log('hi');\n"),
        (
            "plugins/@acme/wrong/onde.plugin.json",
            r#"{"format":"onde-plugin/1","name":"@acme/wrong","version":"0.1.0","target":"x86_64-pc-windows-msvc"}"#,
        ),
        (
            "plugins/@acme/wrong/package.json",
            r#"{"name":"@acme/wrong","version":"0.1.0","main":"index.js"}"#,
        ),
        ("plugins/@acme/wrong/index.js", "module.exports = {};\n"),
    ]);
    let out = tempfile::tempdir().expect("tempdir");
    let dir_out = out.path().join("bad-bundle");
    let built = bundle_cmd(&sdk, proj.path(), "main.js", &dir_out, &[]);
    assert!(
        !built.status.success(),
        "mismatched target must fail at build time"
    );
    let err = String::from_utf8_lossy(&built.stderr);
    assert!(err.contains("does not match build target"), "{err}");
    assert!(
        !dir_out.exists(),
        "no output directory may be written on failure"
    );
}
