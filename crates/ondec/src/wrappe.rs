//! The wrappe backend: a self-extracting executable, no C toolchain.
//!
//! `wrappe` appends a zstd-compressed payload to a prebuilt runner image and unpacks it at run
//! time. It is the cheap answer to "I need *a* binary and I do not have a compiler": no SDK, no
//! `cc`, no payload format, and it works on every cell wrappe ships a runner for.
//!
//! It is not the default, and it is not a replacement for the linked backend:
//!
//! - the app is **parsed at every start** (no bytecode), so startup is the bundler's source
//!   parse, not a bytecode load;
//! - it **extracts to disk** (temp, local or cwd) and spawns `onde`, so there is a directory to
//!   clean up and a child process to reason about;
//! - the appended payload is **outside the signed code**. On macOS, re-signing an appended binary
//!   does not seal the appended bytes (verified: `codesign --verify` passes and `spctl` rejects
//!   it), so a wrappe build is a development artifact or an unsigned distribution, not a
//!   notarizable app.
//!
//! The staging step is still this tool's: the same bundled modules, placed at their payload keys
//! so their relative imports keep working, plus the runtime binary and any `--asset` copies.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::build_cmd::Request;
use crate::frontend::Chunk;
use crate::plugins::{self, DiscoveredPlugin};
use crate::target::Target;
use crate::toolchain::Toolchain;

/// Wrappe-specific options.
#[derive(Debug, Clone)]
pub struct Options {
    /// `--wrappe`: the packer command.
    pub program: String,
    /// `--runtime`: the `onde` binary to embed.
    pub runtime: Option<PathBuf>,
    /// `--asset`: files or directories to copy into the payload.
    pub assets: Vec<PathBuf>,
    /// `--unpack-target`.
    pub unpack: Unpack,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            program: "wrappe".to_owned(),
            runtime: None,
            assets: Vec::new(),
            unpack: Unpack::Temp,
        }
    }
}

/// Where wrappe unpacks the payload before running it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unpack {
    /// The system temp directory (wrappe's default).
    Temp,
    /// Next to the executable.
    Local,
    /// The current directory.
    Cwd,
}

impl Unpack {
    /// Parse `--unpack-target`.
    pub fn parse(name: &str) -> Result<Unpack, String> {
        match name {
            "temp" => Ok(Unpack::Temp),
            "local" => Ok(Unpack::Local),
            "cwd" => Ok(Unpack::Cwd),
            other => Err(format!(
                "unknown --unpack-target {other:?}; expected temp, local or cwd"
            )),
        }
    }
}

/// Stage the app and run wrappe.
#[allow(clippy::too_many_arguments)]
pub fn pack(
    request: &Request,
    target: &Target,
    output: &Path,
    chunks: &[Chunk],
    entry: &str,
    maps: &[(String, String)],
    discovered: &[DiscoveredPlugin],
    started: Instant,
) -> Result<(), String> {
    let stage = tempfile::Builder::new()
        .prefix("ondec-wrappe-")
        .tempdir()
        .map_err(|error| format!("cannot create a staging directory: {error}"))?;

    let runtime = runtime_path(request, target)?;
    let (runtime_name, entry_key) = stage_bundle(
        stage.path(),
        target,
        &runtime,
        chunks,
        entry,
        maps,
        &request.wrappe.assets,
        discovered,
        request.bundle_plugins,
        request.verbose,
    )?;

    let command = vec![
        request.wrappe.program.clone(),
        "--input".to_owned(),
        stage.path().display().to_string(),
        "--runner".to_owned(),
        target.tuple.clone(),
        "--unpack-target".to_owned(),
        match request.wrappe.unpack {
            Unpack::Temp => "temp",
            Unpack::Local => "local",
            Unpack::Cwd => "cwd",
        }
        .to_owned(),
        "-o".to_owned(),
        output.display().to_string(),
        runtime_name.to_owned(),
        entry_key,
    ];
    if request.print_command {
        println!("{}", Toolchain::render(&command));
        return Ok(());
    }
    if request.verbose {
        eprintln!("ondec: wrappe: {}", Toolchain::render(&command));
    }

    let (program, args) = command.split_first().expect("a non-empty command");
    let status = std::process::Command::new(program)
        .args(args)
        .status()
        .map_err(|error| {
            format!(
                "cannot run {}: {error}\n  install wrappe, or pass --wrappe <path>; the linked \
                 backend (--packager link) needs no extra tool",
                request.wrappe.program
            )
        })?;
    if !status.success() {
        return Err(format!("wrappe failed ({status})"));
    }

    let size = fs::metadata(output)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let plugin_note = if discovered.is_empty() {
        String::new()
    } else {
        format!(", {} plugin(s)", discovered.len())
    };
    println!(
        "ondec: built {} ({}, wrappe) — {} module(s), {} executable{plugin_note}, {:.1}s",
        output.display(),
        target,
        chunks.len(),
        crate::build_cmd::human(size as usize),
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn stage_bundle(
    stage_dir: &Path,
    target: &Target,
    runtime: &Path,
    chunks: &[Chunk],
    entry: &str,
    maps: &[(String, String)],
    assets: &[PathBuf],
    discovered: &[DiscoveredPlugin],
    bundle_plugins: bool,
    verbose: bool,
) -> Result<(&'static str, String), String> {
    // Modules keep their keys: their imports are relative paths, and moving a chunk would break
    // every `../chunks/x.js` that points at it.
    for chunk in chunks {
        let path = stage_dir.join(&chunk.key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("create {}: {error}", parent.display()))?;
        }
        fs::write(&path, &chunk.code)
            .map_err(|error| format!("write {}: {error}", path.display()))?;
    }
    for (key, map) in maps {
        let path = stage_dir.join(key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("create {}: {error}", parent.display()))?;
        }
        fs::write(&path, map).map_err(|error| format!("write {}: {error}", path.display()))?;
    }

    let runtime_name = if target.libc == crate::target::Libc::Msvc {
        "onde.exe"
    } else {
        "onde"
    };
    fs::copy(runtime, stage_dir.join(runtime_name))
        .map_err(|error| format!("copy {}: {error}", runtime.display()))?;

    for asset in assets {
        copy_asset(asset, stage_dir)?;
    }

    if !discovered.is_empty() {
        let staged = plugins::stage_plugins(discovered, stage_dir, bundle_plugins)?;
        if verbose {
            eprintln!(
                "ondec: staged {} plugin(s) into {} ({} file(s), {})",
                discovered.len(),
                staged.root.display(),
                staged.files_copied,
                if bundle_plugins {
                    "binary-only"
                } else {
                    "full"
                }
            );
        }
    }

    let entry_key = chunks
        .iter()
        .find(|chunk| chunk.key == entry)
        .map(|chunk| chunk.key.clone())
        .ok_or_else(|| format!("the bundle has no entry chunk matching {entry:?}"))?;

    Ok((runtime_name, entry_key))
}

/// The runtime binary to embed: `--runtime`, else a `onde-<tuple>` next to this tool.
fn runtime_path(request: &Request, target: &Target) -> Result<PathBuf, String> {
    if let Some(runtime) = &request.wrappe.runtime {
        if !runtime.is_file() {
            return Err(format!("--runtime {} is not a file", runtime.display()));
        }
        return Ok(runtime.clone());
    }
    let name = if target.libc == crate::target::Libc::Msvc {
        format!("onde-{}.exe", target.tuple)
    } else {
        format!("onde-{}", target.tuple)
    };
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .map(|dir| dir.join(&name));
    match beside {
        Some(path) if path.is_file() => Ok(path),
        _ => Err(format!(
            "no runtime for {}: pass --runtime <path> to a {} binary, or publish it next to ondec \
             as {name}",
            target, name
        )),
    }
}

fn copy_asset(asset: &Path, stage: &Path) -> Result<(), String> {
    let name = asset
        .file_name()
        .ok_or_else(|| format!("{} has no file name", asset.display()))?;
    let destination = stage.join(name);
    if asset.is_dir() {
        copy_directory(asset, &destination)
    } else {
        fs::copy(asset, &destination)
            .map(|_| ())
            .map_err(|error| format!("copy {}: {error}", asset.display()))
    }
}

fn copy_directory(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|error| format!("create {}: {error}", to.display()))?;
    let entries =
        fs::read_dir(from).map_err(|error| format!("read {}: {error}", from.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("read {}: {error}", from.display()))?;
        let source = entry.path();
        let destination = to.join(entry.file_name());
        if source.is_dir() {
            copy_directory(&source, &destination)?;
        } else {
            fs::copy(&source, &destination)
                .map_err(|error| format!("copy {}: {error}", source.display()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpack_targets_are_exact() {
        assert_eq!(Unpack::parse("temp"), Ok(Unpack::Temp));
        assert_eq!(Unpack::parse("local"), Ok(Unpack::Local));
        assert_eq!(Unpack::parse("cwd"), Ok(Unpack::Cwd));
        assert!(Unpack::parse("tmp").is_err());
    }

    #[test]
    fn copying_a_directory_keeps_its_shape() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("assets");
        fs::create_dir_all(source.join("nested")).unwrap();
        fs::write(source.join("a.txt"), b"a").unwrap();
        fs::write(source.join("nested/b.txt"), b"b").unwrap();

        let stage = dir.path().join("stage");
        fs::create_dir_all(&stage).unwrap();
        copy_asset(&source, &stage).unwrap();

        assert_eq!(fs::read(stage.join("assets/a.txt")).unwrap(), b"a");
        assert_eq!(fs::read(stage.join("assets/nested/b.txt")).unwrap(), b"b");
    }

    #[test]
    fn stages_plugins_and_selects_matching_entry_on_multi_entry_builds() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path().join("onde");
        fs::write(&runtime, b"FAKE_ONDE").unwrap();

        let plugin_dir = dir.path().join("plugins/@acme/demo");
        fs::create_dir_all(plugin_dir.join("lib")).unwrap();
        fs::write(
            plugin_dir.join("onde.plugin.json"),
            r#"{"format":"onde-plugin/1","name":"@acme/demo","version":"1.0.0","target":"aarch64-apple-darwin","artifacts":{"native":{"dylib":"lib/libdemo.dylib"}}}"#,
        )
        .unwrap();
        fs::write(plugin_dir.join("lib/libdemo.dylib"), b"DYLIB").unwrap();
        fs::write(plugin_dir.join("index.js"), b"module.exports = 1;").unwrap();

        let plugin = DiscoveredPlugin {
            id: "@acme/demo".to_owned(),
            dir: plugin_dir.clone(),
            entry: plugin_dir.join("index.js"),
            target: "aarch64-apple-darwin".to_owned(),
            native_dylib: Some("lib/libdemo.dylib".to_owned()),
            wasm_module: None,
        };

        // Sorted lexicographically: `a-worker.js` precedes `z-main.js`, both are entries.
        let chunks = vec![
            Chunk {
                key: "src/a-worker.js".to_owned(),
                code: "export const w = 1;\n".to_owned(),
                is_entry: true,
            },
            Chunk {
                key: "src/z-main.js".to_owned(),
                code: "console.log('main');\n".to_owned(),
                is_entry: true,
            },
        ];

        let target = Target::parse("aarch64-apple-darwin").unwrap();
        let stage = dir.path().join("stage");
        fs::create_dir_all(&stage).unwrap();

        let (rt_name, selected_entry) = stage_bundle(
            &stage,
            &target,
            &runtime,
            &chunks,
            "src/z-main.js",
            &[],
            &[],
            &[plugin],
            true,
            false,
        )
        .expect("stage wrappe bundle");

        assert_eq!(rt_name, "onde");
        assert_eq!(selected_entry, "src/z-main.js");
        assert!(stage
            .join("onde-plugins/@acme/demo/onde.plugin.json")
            .is_file());
        assert!(stage
            .join("onde-plugins/@acme/demo/lib/libdemo.dylib")
            .is_file());
        assert!(!stage.join("onde-plugins/@acme/demo/index.js").exists());
    }
}
