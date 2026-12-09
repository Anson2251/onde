//! Bundle a standalone onde executable together with its plugins and assets.
//!
//! Supported output formats:
//! - `dir` (default): portable directory `<out>/<name>` + `<out>/onde-plugins/<id>/`
//! - `zip`: standard `.zip` archive containing `<name>/<name>` + `<name>/onde-plugins/<id>/`
//!   with Unix executable mode bits preserved
//! - `app` (macOS only): native `<Out>.app` bundle (`Contents/Info.plist`,
//!   `Contents/MacOS/<name>`, `Contents/Resources/onde-plugins/<id>/`)
//!
//! By default (`--bundle-plugins`, on for `ondec bundle`), plugin JavaScript glue is bundled into
//! the executable's bytecode payload so `<bundle>/onde-plugins/<id>/` contains only
//! `onde.plugin.json` and binary artifacts (`.dylib`/`.so`/`.dll`/`.wasm`). All manifest and
//! target validation happens here at bundle time; the compiled app does zero extra runtime
//! validation.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::build_cmd::{self, Packager, Request};
use crate::frontend;
use crate::plugins::{self, DiscoveredPlugin};
use crate::sign;
use crate::target::{Libc, Target};
use crate::zip_writer;

/// Output package format for `ondec bundle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BundleFormat {
    /// Portable directory layout (`<out>/<name>` + `<out>/onde-plugins/`).
    Dir,
    /// Portable ZIP archive preserving Unix permissions.
    Zip,
    /// macOS `.app` application bundle.
    App,
}

impl BundleFormat {
    /// Parse `--format dir|zip|app`.
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "dir" => Ok(Self::Dir),
            "zip" => Ok(Self::Zip),
            "app" => Ok(Self::App),
            other => Err(format!(
                "unknown --format {other:?}; expected dir, zip, or app"
            )),
        }
    }

    /// Infer format from `-o` suffix when `--format` is omitted.
    pub fn infer(output: Option<&Path>) -> Self {
        let Some(path) = output else {
            return Self::Dir;
        };
        let lower = path.to_string_lossy().to_ascii_lowercase();
        if lower.ends_with(".zip") {
            Self::Zip
        } else if lower.ends_with(".app") {
            Self::App
        } else {
            Self::Dir
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Dir => "dir",
            Self::Zip => "zip",
            Self::App => "app",
        }
    }
}

/// Everything one `ondec bundle` invocation needs.
#[derive(Debug)]
pub struct BundleRequest {
    /// Underlying build request (with `bundle_plugins` defaulting to `true`).
    pub build: Request,
    /// Explicit `--format`, or `None` to infer from `-o` (default `dir`).
    pub format: Option<BundleFormat>,
    /// Executable / app display name (defaults to `-o` stem or entry stem).
    pub name: Option<String>,
    /// macOS `CFBundleIdentifier` for `--format app`.
    pub bundle_id: Option<String>,
    /// Bundle version string for macOS `Info.plist`.
    pub bundle_version: String,
    /// Additional files or directories to copy beside the executable.
    pub assets: Vec<PathBuf>,
}

/// Execute `ondec bundle`.
pub fn run(request: &BundleRequest) -> Result<(), String> {
    let started = Instant::now();
    if request.build.packager != Packager::Link {
        return Err("ondec bundle only supports --packager link".to_owned());
    }

    let target = match &request.build.target {
        Some(tuple) => Target::parse(tuple)?,
        None => Target::host()?,
    };
    let format = request
        .format
        .unwrap_or_else(|| BundleFormat::infer(request.build.output.as_deref()));

    if format == BundleFormat::App && target.libc != Libc::Darwin {
        return Err(format!(
            "--format app is macOS-only; {} is a {} target",
            target.tuple,
            target.libc_name()
        ));
    }

    let app_name = resolve_app_name(request);
    let exe_name = format!("{app_name}{}", target.exe_suffix());
    let output = resolve_output_path(request, format, &app_name);

    let root = frontend::project_root(&request.build.frontend)?;
    let discovered = plugins::discover(&plugins::DiscoverOptions {
        project_root: root,
        target: target.tuple.clone(),
        auto_discover: !request.build.no_plugins,
        explicit: request.build.plugins.clone(),
    })?;

    let sign_spec = sign::Spec::parse(&request.build.sign)?;

    match format {
        BundleFormat::Dir => run_dir(
            request,
            &target,
            &output,
            &exe_name,
            &discovered,
            &sign_spec,
            started,
        ),
        BundleFormat::App => run_app(
            request,
            &target,
            &output,
            &app_name,
            &exe_name,
            &discovered,
            &sign_spec,
            started,
        ),
        BundleFormat::Zip => run_zip(
            request,
            &target,
            &output,
            &app_name,
            &exe_name,
            &discovered,
            &sign_spec,
            started,
        ),
    }
}

fn run_dir(
    request: &BundleRequest,
    target: &Target,
    output_dir: &Path,
    exe_name: &str,
    discovered: &[DiscoveredPlugin],
    sign_spec: &sign::Spec,
    started: Instant,
) -> Result<(), String> {
    let exe_path = output_dir.join(exe_name);
    if !request.build.print_command {
        prepare_runtime_dir(output_dir)?;
    }

    let built = build_cmd::build_executable(&request.build, target, &exe_path, discovered)?;
    let staged_files = stage_and_sign_runtime_dir(
        request, target, output_dir, &exe_path, discovered, sign_spec,
    )?;

    if request.build.print_command {
        return Ok(());
    }

    print_summary(
        BundleFormat::Dir,
        output_dir,
        target,
        &built,
        discovered.len(),
        staged_files,
        request.build.bundle_plugins,
        None,
        started,
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_app(
    request: &BundleRequest,
    target: &Target,
    app_dir: &Path,
    app_name: &str,
    exe_name: &str,
    discovered: &[DiscoveredPlugin],
    sign_spec: &sign::Spec,
    started: Instant,
) -> Result<(), String> {
    let contents_dir = app_dir.join("Contents");
    let macos_dir = contents_dir.join("MacOS");
    let resources_dir = contents_dir.join("Resources");
    let exe_path = macos_dir.join(exe_name);

    if !request.build.print_command {
        fs::create_dir_all(&macos_dir)
            .map_err(|err| format!("cannot create {}: {err}", macos_dir.display()))?;
        prepare_runtime_dir(&resources_dir)?;
        let bundle_id = request
            .bundle_id
            .clone()
            .unwrap_or_else(|| default_bundle_id(app_name));
        let plist = render_info_plist(app_name, exe_name, &bundle_id, &request.bundle_version);
        let plist_path = contents_dir.join("Info.plist");
        fs::write(&plist_path, plist)
            .map_err(|err| format!("cannot write {}: {err}", plist_path.display()))?;
    }

    let built = build_cmd::build_executable(&request.build, target, &exe_path, discovered)?;
    let staged_files = stage_and_sign_runtime_dir(
        request,
        target,
        &resources_dir,
        &exe_path,
        discovered,
        sign_spec,
    )?;

    // Sign the outer .app bundle last so macOS seals Info.plist + MacOS/ + Resources/.
    if request.build.verbose && *sign_spec != sign::Spec::None {
        eprintln!("ondec: sign app bundle: {}", app_dir.display());
    }
    sign::run(sign_spec, app_dir, target, request.build.print_command)?;

    if request.build.print_command {
        return Ok(());
    }

    print_summary(
        BundleFormat::App,
        app_dir,
        target,
        &built,
        discovered.len(),
        staged_files,
        request.build.bundle_plugins,
        None,
        started,
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_zip(
    request: &BundleRequest,
    target: &Target,
    output_zip: &Path,
    app_name: &str,
    exe_name: &str,
    discovered: &[DiscoveredPlugin],
    sign_spec: &sign::Spec,
    started: Instant,
) -> Result<(), String> {
    let staging = tempfile::Builder::new()
        .prefix("ondec-bundle-")
        .tempdir()
        .map_err(|err| format!("cannot create staging directory: {err}"))?;
    let exe_path = staging.path().join(exe_name);

    let built = build_cmd::build_executable(&request.build, target, &exe_path, discovered)?;
    let staged_files = stage_and_sign_runtime_dir(
        request,
        target,
        staging.path(),
        &exe_path,
        discovered,
        sign_spec,
    )?;

    if request.build.print_command {
        return Ok(());
    }

    zip_writer::write_dir_zip(staging.path(), output_zip, app_name)?;
    let archive_bytes = fs::metadata(output_zip).map(|m| m.len()).unwrap_or(0);

    print_summary(
        BundleFormat::Zip,
        output_zip,
        target,
        &built,
        discovered.len(),
        staged_files,
        request.build.bundle_plugins,
        Some(archive_bytes),
        started,
    );
    Ok(())
}

fn prepare_runtime_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    let stale_plugins = dir.join("onde-plugins");
    if stale_plugins.exists() {
        fs::remove_dir_all(&stale_plugins)
            .map_err(|err| format!("cannot clean {}: {err}", stale_plugins.display()))?;
    }
    Ok(())
}

fn stage_and_sign_runtime_dir(
    request: &BundleRequest,
    target: &Target,
    runtime_dir: &Path,
    exe_path: &Path,
    discovered: &[DiscoveredPlugin],
    sign_spec: &sign::Spec,
) -> Result<usize, String> {
    let mut staged_files = 0usize;

    if request.build.print_command {
        for plugin in discovered {
            if let Some(rel) = &plugin.native_dylib {
                let dst = runtime_dir.join("onde-plugins").join(&plugin.id).join(rel);
                sign::run(sign_spec, &dst, target, true)?;
            }
        }
        sign::run(sign_spec, exe_path, target, true)?;
        return Ok(0);
    }

    for asset in &request.assets {
        copy_asset(asset, runtime_dir)?;
    }

    if !discovered.is_empty() {
        let staged = plugins::stage_plugins(discovered, runtime_dir, request.build.bundle_plugins)?;
        staged_files = staged.files_copied;
        if request.build.verbose {
            eprintln!(
                "ondec: staged {} plugin(s) into {} ({} file(s), {})",
                discovered.len(),
                staged.root.display(),
                staged.files_copied,
                if request.build.bundle_plugins {
                    "binary-only"
                } else {
                    "full"
                }
            );
        }
        for binary in &staged.native_binaries {
            if request.build.verbose && *sign_spec != sign::Spec::None {
                eprintln!("ondec: sign plugin binary: {}", binary.display());
            }
            sign::run(sign_spec, binary, target, false)?;
        }
    }

    if request.build.verbose && *sign_spec != sign::Spec::None {
        eprintln!("ondec: sign executable: {}", exe_path.display());
    }
    sign::run(sign_spec, exe_path, target, false)?;

    Ok(staged_files)
}

fn copy_asset(src: &Path, dest_dir: &Path) -> Result<(), String> {
    if !src.exists() {
        return Err(format!("--asset {}: path does not exist", src.display()));
    }
    let name = src
        .file_name()
        .ok_or_else(|| format!("--asset {}: path has no file name", src.display()))?;
    let dst = dest_dir.join(name);
    if src.is_dir() {
        plugins::copy_dir_recursive(src, &dst)?;
    } else {
        fs::copy(src, &dst)
            .map_err(|err| format!("cannot copy {} to {}: {err}", src.display(), dst.display()))?;
    }
    Ok(())
}

fn resolve_app_name(request: &BundleRequest) -> String {
    if let Some(name) = &request.name {
        return name.clone();
    }
    if let Some(out) = &request.build.output {
        if let Some(stem) = out.file_stem() {
            let s = stem.to_string_lossy();
            if !s.is_empty() {
                return s.into_owned();
            }
        }
    }
    request
        .build
        .entry
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "app".to_owned())
}

fn resolve_output_path(request: &BundleRequest, format: BundleFormat, app_name: &str) -> PathBuf {
    if let Some(out) = &request.build.output {
        let mut path = out.clone();
        match format {
            BundleFormat::Zip
                if !path
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .ends_with(".zip") =>
            {
                path = PathBuf::from(format!("{}.zip", path.display()));
            }
            BundleFormat::App
                if !path
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .ends_with(".app") =>
            {
                path = PathBuf::from(format!("{}.app", path.display()));
            }
            _ => {}
        }
        return path;
    }

    match format {
        BundleFormat::Dir => PathBuf::from(format!("{app_name}-bundle")),
        BundleFormat::Zip => PathBuf::from(format!("{app_name}.zip")),
        BundleFormat::App => PathBuf::from(format!("{app_name}.app")),
    }
}

fn default_bundle_id(app_name: &str) -> String {
    let slug: String = app_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-');
    let id_part = if trimmed.is_empty() { "app" } else { trimmed };
    format!("com.onde.{id_part}")
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn render_info_plist(app_name: &str, exe_name: &str, bundle_id: &str, version: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>CFBundleDisplayName</key>
	<string>{display_name}</string>
	<key>CFBundleExecutable</key>
	<string>{exe_name}</string>
	<key>CFBundleIdentifier</key>
	<string>{bundle_id}</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>{display_name}</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>{version}</string>
	<key>CFBundleVersion</key>
	<string>{version}</string>
	<key>LSMinimumSystemVersion</key>
	<string>11.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
</dict>
</plist>
"#,
        display_name = xml_escape(app_name),
        exe_name = xml_escape(exe_name),
        bundle_id = xml_escape(bundle_id),
        version = xml_escape(version),
    )
}

#[allow(clippy::too_many_arguments)]
fn print_summary(
    format: BundleFormat,
    output: &Path,
    target: &Target,
    built: &build_cmd::BuiltExecutable,
    plugin_count: usize,
    staged_files: usize,
    bundle_plugins: bool,
    archive_bytes: Option<u64>,
    started: Instant,
) {
    let plugin_note = if plugin_count == 0 {
        "no plugins".to_owned()
    } else if bundle_plugins {
        format!("{plugin_count} plugin(s) (JS bundled, {staged_files} binary/manifest file(s))")
    } else {
        format!("{plugin_count} plugin(s) ({staged_files} staged file(s))")
    };
    let size_note = match archive_bytes {
        Some(bytes) => format!(
            "{} archive ({} executable)",
            build_cmd::human(bytes as usize),
            build_cmd::human(built.exe_bytes as usize)
        ),
        None => format!("{} executable", build_cmd::human(built.exe_bytes as usize)),
    };
    println!(
        "ondec: bundled {} [{}] ({}) — {} module(s), {}, {plugin_note}, {:.1}s",
        output.display(),
        format.label(),
        target,
        built.modules,
        size_note,
        started.elapsed().as_secs_f64()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_format_from_output_extension() {
        assert_eq!(BundleFormat::infer(None), BundleFormat::Dir);
        assert_eq!(
            BundleFormat::infer(Some(Path::new("dist/todo"))),
            BundleFormat::Dir
        );
        assert_eq!(
            BundleFormat::infer(Some(Path::new("dist/todo.zip"))),
            BundleFormat::Zip
        );
        assert_eq!(
            BundleFormat::infer(Some(Path::new("dist/Todo.APP"))),
            BundleFormat::App
        );
    }

    #[test]
    fn default_bundle_id_sanitizes_name() {
        assert_eq!(default_bundle_id("Todo App"), "com.onde.todo-app");
        assert_eq!(default_bundle_id("gui_demo"), "com.onde.gui-demo");
    }

    #[test]
    fn info_plist_escapes_xml_characters() {
        let plist = render_info_plist("A & B", "a-b", "com.example.ab", "1.0.0");
        assert!(plist.contains("<string>A &amp; B</string>"));
        assert!(plist.contains("<string>a-b</string>"));
        assert!(plist.contains("<string>com.example.ab</string>"));
        assert!(plist.contains("<key>NSHighResolutionCapable</key>"));
    }
}
