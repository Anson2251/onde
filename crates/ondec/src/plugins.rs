//! Plugin discovery, build-time validation, and staging for `ondec` (ADR-0012 §9).
//!
//! Validation happens once here, at build/bundle time. The compiled app performs zero extra
//! target/hash/manifest validation at runtime: it simply calls `onde:plugin.resolve(id)` /
//! `onde:plugin.manifest(id)` against `<exe-dir>/onde-plugins/` and opens the staged binary.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use ln_modules::{Kind, PluginRoot, Resolution, Resolver};
use serde_json::Value;

/// One validated plugin ready for JS glue bundling and/or native artifact staging.
#[derive(Debug, Clone)]
pub struct DiscoveredPlugin {
    /// Package ID, e.g. `"@onde/gui-iup"` or `"sys-strlen"`.
    pub id: String,
    /// Source plugin directory on disk.
    pub dir: PathBuf,
    /// Resolved JavaScript entry point for bundling glue into the payload.
    pub entry: PathBuf,
    /// Declared `target` from `onde.plugin.json` (Rust triple or `"any"`).
    pub target: String,
    /// Optional relative path to native shared library (`artifacts.native.dylib`).
    pub native_dylib: Option<String>,
    /// Optional relative path to wasm module (`artifacts.wasm.module`).
    pub wasm_module: Option<String>,
}

/// Inputs for plugin discovery.
#[derive(Debug, Clone)]
pub struct DiscoverOptions {
    /// Project root containing `onde.plugins.json` / `plugins/`.
    pub project_root: PathBuf,
    /// Target Rust tuple being built (e.g. `aarch64-apple-darwin`).
    pub target: String,
    /// Auto-discover all plugins declared in `<project_root>/onde.plugins.json`.
    pub auto_discover: bool,
    /// Explicit `--plugin <id-or-dir>` entries (added to or overriding `onde.plugins.json`).
    pub explicit: Vec<String>,
}

/// Outcome of staging plugins into `<out>/onde-plugins/`.
#[derive(Debug, Clone)]
pub struct StagedPlugins {
    /// The `<out>/onde-plugins` directory.
    pub root: PathBuf,
    /// Staged native shared library files (to be signed before the executable when `--sign` is set).
    pub native_binaries: Vec<PathBuf>,
    /// Total files written across all staged plugins.
    pub files_copied: usize,
}

/// Discover and validate plugins for the given project and build target.
pub fn discover(options: &DiscoverOptions) -> Result<Vec<DiscoveredPlugin>, String> {
    let mut selected: BTreeMap<String, PathBuf> = BTreeMap::new();
    let plugins_dir = options.project_root.join("plugins");

    if options.auto_discover {
        let set_path = options.project_root.join("onde.plugins.json");
        if set_path.is_file() {
            let raw = fs::read_to_string(&set_path)
                .map_err(|err| format!("cannot read {}: {err}", set_path.display()))?;
            let doc: Value = serde_json::from_str(&raw)
                .map_err(|err| format!("invalid JSON in {}: {err}", set_path.display()))?;
            if let Some(fmt) = doc.get("format").and_then(Value::as_str) {
                if fmt != "onde-plugin-set/1" {
                    return Err(format!(
                        "{}: unsupported format {fmt:?} (expected \"onde-plugin-set/1\")",
                        set_path.display()
                    ));
                }
            }
            if let Some(map) = doc.get("plugins").and_then(Value::as_object) {
                for id in map.keys() {
                    let dir = plugins_dir.join(id);
                    if !dir.is_dir() {
                        return Err(format!(
                            "plugin '{id}' is declared in {} but missing at {}; run `tuckbox plugin install`",
                            set_path.display(),
                            dir.display()
                        ));
                    }
                    selected.insert(id.clone(), dir);
                }
            }
        }
    }

    for spec in &options.explicit {
        let as_path = Path::new(spec);
        let candidate = if as_path.is_absolute() {
            as_path.to_path_buf()
        } else {
            options.project_root.join(as_path)
        };
        if candidate.is_dir() && candidate.join("onde.plugin.json").is_file() {
            let manifest = read_manifest(&candidate)?;
            let id = manifest
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    format!(
                        "{}: missing string field \"name\"",
                        candidate.join("onde.plugin.json").display()
                    )
                })?
                .to_owned();
            selected.insert(id, candidate);
        } else {
            let dir = plugins_dir.join(spec);
            if !dir.is_dir() {
                return Err(format!(
                    "cannot find --plugin {spec:?}: not a plugin directory and not installed at {}",
                    dir.display()
                ));
            }
            selected.insert(spec.clone(), dir);
        }
    }

    let mut plugins = Vec::with_capacity(selected.len());
    for (id, dir) in selected {
        let canonical_dir = dir
            .canonicalize()
            .map_err(|err| format!("cannot resolve plugin directory {}: {err}", dir.display()))?;
        plugins.push(validate_plugin(&id, &canonical_dir, &options.target)?);
    }

    Ok(plugins)
}

fn read_manifest(dir: &Path) -> Result<Value, String> {
    let manifest_path = dir.join("onde.plugin.json");
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|err| format!("cannot read {}: {err}", manifest_path.display()))?;
    serde_json::from_str(&raw)
        .map_err(|err| format!("invalid JSON in {}: {err}", manifest_path.display()))
}

fn validate_plugin(id: &str, dir: &Path, target: &str) -> Result<DiscoveredPlugin, String> {
    let manifest_path = dir.join("onde.plugin.json");
    let manifest = read_manifest(dir)?;

    let format = manifest
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if format != "onde-plugin/1" {
        return Err(format!(
            "{}: unsupported plugin format {format:?} (expected \"onde-plugin/1\")",
            manifest_path.display()
        ));
    }

    let manifest_name = manifest
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if manifest_name != id {
        return Err(format!(
            "{}: manifest name {manifest_name:?} does not match plugin id {id:?}",
            manifest_path.display()
        ));
    }

    let plugin_target = manifest
        .get("target")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{}: missing \"target\" field", manifest_path.display()))?;
    if plugin_target != "any" && plugin_target != target {
        return Err(format!(
            "plugin '{id}' targets '{plugin_target}', which does not match build target '{target}'"
        ));
    }

    let native_dylib = manifest
        .pointer("/artifacts/native/dylib")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if let Some(rel) = &native_dylib {
        validate_relative_file(dir, rel, "artifacts.native.dylib")?;
    }

    let wasm_module = manifest
        .pointer("/artifacts/wasm/module")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if let Some(rel) = &wasm_module {
        validate_relative_file(dir, rel, "artifacts.wasm.module")?;
    }

    let entry = resolve_plugin_entry(id, dir)?;

    Ok(DiscoveredPlugin {
        id: id.to_owned(),
        dir: dir.to_path_buf(),
        entry,
        target: plugin_target.to_owned(),
        native_dylib,
        wasm_module,
    })
}

fn validate_relative_file(dir: &Path, rel: &str, field: &str) -> Result<(), String> {
    let path = Path::new(rel);
    if path.is_absolute()
        || path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!(
            "{}: {field} path {rel:?} must stay inside the plugin directory",
            dir.display()
        ));
    }
    let full = dir.join(path);
    if !full.is_file() {
        return Err(format!(
            "{}: declared {field} file {rel:?} does not exist at {}",
            dir.display(),
            full.display()
        ));
    }
    Ok(())
}

/// Resolve a plugin's JavaScript entry point using `ln-modules`'s package resolution rules.
fn resolve_plugin_entry(id: &str, dir: &Path) -> Result<PathBuf, String> {
    // Anchor a temporary PluginRoot at the parent root of `<root>/<id>`.
    let root_dir = if id.starts_with('@') {
        dir.parent()
            .and_then(Path::parent)
            .ok_or_else(|| format!("cannot determine plugin root for {}", dir.display()))?
    } else {
        dir.parent()
            .ok_or_else(|| format!("cannot determine plugin root for {}", dir.display()))?
    };

    let resolver = Resolver::with_plugin_roots(
        root_dir,
        vec![PluginRoot {
            dir: root_dir.to_path_buf(),
            builtin: false,
        }],
    );
    let spec = format!("onde:plugin/{id}");
    let from = root_dir.join("__entry__.js");

    let resolved = resolver
        .resolve(&spec, &from, Kind::Require)
        .or_else(|_| resolver.resolve(&spec, &from, Kind::Import))
        .map_err(|err| format!("cannot resolve entry for plugin '{id}': {}", err.message))?;

    match resolved {
        Resolution::File { path, .. } => Ok(path),
        _ => Err(format!(
            "plugin '{id}' did not resolve to a JavaScript file"
        )),
    }
}

/// Resolve a bare, scoped, or `onde:plugin/<id>` specifier against the discovered plugin set.
///
/// Returns `Ok(Some(entry))` on a unique match, `Ok(None)` when no plugin matches, or `Err(msg)`
/// when an unscoped short name matches multiple vendors.
pub fn resolve_specifier(
    plugins: &[DiscoveredPlugin],
    specifier: &str,
) -> Result<Option<PathBuf>, String> {
    if let Some(id) = specifier.strip_prefix("onde:plugin/") {
        return match plugins.iter().find(|p| p.id == id) {
            Some(plugin) => Ok(Some(plugin.entry.clone())),
            None => Err(format!(
                "plugin '{specifier}' is not declared in onde.plugins.json or --plugin"
            )),
        };
    }

    // Never match relative, absolute, URL, builtin, or subpath specifiers.
    if specifier.is_empty()
        || specifier.starts_with('.')
        || specifier.starts_with('/')
        || specifier.starts_with('#')
        || specifier.contains(':')
    {
        return Ok(None);
    }

    if specifier.starts_with('@') {
        // Exact `@scope/name` with no subpath.
        if specifier.matches('/').count() != 1 {
            return Ok(None);
        }
        return Ok(plugins
            .iter()
            .find(|p| p.id == specifier)
            .map(|p| p.entry.clone()));
    }

    // Unscoped short name with no subpath (`gui-iup`, `sys-strlen`).
    if specifier.contains('/') {
        return Ok(None);
    }

    let matches: Vec<&DiscoveredPlugin> = plugins
        .iter()
        .filter(|p| {
            p.id == specifier
                || p.id
                    .split_once('/')
                    .map(|(_, short)| short == specifier)
                    .unwrap_or(false)
        })
        .collect();

    match matches.len() {
        0 => Ok(None),
        1 => Ok(Some(matches[0].entry.clone())),
        _ => {
            let names: Vec<&str> = matches.iter().map(|p| p.id.as_str()).collect();
            Err(format!(
                "ambiguous plugin specifier '{specifier}': multiple plugins match ({}). Specify the vendor-scoped name (for example '{}').",
                names.join(", "),
                names[0]
            ))
        }
    }
}

/// Stage plugins into `<dest_dir>/onde-plugins/<id>/`.
///
/// When `binary_only` is true (JS glue bundled into the executable), only `onde.plugin.json` and
/// the declared native/wasm binary artifacts are copied — zero `.js` / source files exist on disk.
/// When `binary_only` is false, each plugin directory is copied whole.
pub fn stage_plugins(
    plugins: &[DiscoveredPlugin],
    dest_dir: &Path,
    binary_only: bool,
) -> Result<StagedPlugins, String> {
    let root = dest_dir.join("onde-plugins");
    let mut native_binaries = Vec::new();
    let mut files_copied = 0usize;

    if plugins.is_empty() {
        return Ok(StagedPlugins {
            root,
            native_binaries,
            files_copied,
        });
    }

    fs::create_dir_all(&root).map_err(|err| format!("cannot create {}: {err}", root.display()))?;

    for plugin in plugins {
        let plugin_dest = root.join(&plugin.id);
        if plugin_dest.exists() {
            fs::remove_dir_all(&plugin_dest)
                .map_err(|err| format!("cannot replace {}: {err}", plugin_dest.display()))?;
        }
        fs::create_dir_all(&plugin_dest)
            .map_err(|err| format!("cannot create {}: {err}", plugin_dest.display()))?;

        if binary_only {
            copy_file_preserving_mode(
                &plugin.dir.join("onde.plugin.json"),
                &plugin_dest.join("onde.plugin.json"),
            )?;
            files_copied += 1;

            if let Some(rel) = &plugin.native_dylib {
                let dst = plugin_dest.join(rel);
                copy_file_preserving_mode(&plugin.dir.join(rel), &dst)?;
                native_binaries.push(dst);
                files_copied += 1;
            }
            if let Some(rel) = &plugin.wasm_module {
                let dst = plugin_dest.join(rel);
                copy_file_preserving_mode(&plugin.dir.join(rel), &dst)?;
                files_copied += 1;
            }
        } else {
            files_copied += copy_dir_recursive(&plugin.dir, &plugin_dest)?;
            if let Some(rel) = &plugin.native_dylib {
                native_binaries.push(plugin_dest.join(rel));
            }
        }
    }

    Ok(StagedPlugins {
        root,
        native_binaries,
        files_copied,
    })
}

fn copy_file_preserving_mode(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("cannot create {}: {err}", parent.display()))?;
    }
    fs::copy(src, dst)
        .map_err(|err| format!("cannot copy {} to {}: {err}", src.display(), dst.display()))?;
    let perms = fs::metadata(src)
        .map_err(|err| format!("cannot stat {}: {err}", src.display()))?
        .permissions();
    fs::set_permissions(dst, perms)
        .map_err(|err| format!("cannot set permissions on {}: {err}", dst.display()))?;
    Ok(())
}

pub(crate) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    fs::create_dir_all(dst).map_err(|err| format!("cannot create {}: {err}", dst.display()))?;
    let mut count = 0usize;
    let mut entries: Vec<_> = fs::read_dir(src)
        .map_err(|err| format!("cannot read {}: {err}", src.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("cannot read {}: {err}", src.display()))?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let name = entry.file_name();
        if name == ".build" || name == ".git" || name == ".DS_Store" {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name);
        let file_type = entry
            .file_type()
            .map_err(|err| format!("cannot stat {}: {err}", src_path.display()))?;
        if file_type.is_dir() {
            count += copy_dir_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            copy_file_preserving_mode(&src_path, &dst_path)?;
            count += 1;
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_plugin(root: &Path, id: &str, target: &str, dylib_rel: Option<&str>) {
        let dir = root.join("plugins").join(id);
        fs::create_dir_all(&dir).unwrap();
        let artifacts = match dylib_rel {
            Some(rel) => {
                let full = dir.join(rel);
                if let Some(parent) = full.parent() {
                    fs::create_dir_all(parent).unwrap();
                }
                fs::write(full, b"FAKE_DYLIB").unwrap();
                format!(r#","artifacts":{{"native":{{"dylib":"{rel}"}}}}"#)
            }
            None => String::new(),
        };
        fs::write(
            dir.join("onde.plugin.json"),
            format!(r#"{{"format":"onde-plugin/1","name":"{id}","target":"{target}"{artifacts}}}"#),
        )
        .unwrap();
        fs::write(dir.join("package.json"), r#"{"main":"index.js"}"#).unwrap();
        fs::write(dir.join("index.js"), "module.exports = { ok: true };\n").unwrap();
    }

    #[test]
    fn discovers_and_stages_binary_only_without_js_files() {
        let proj = tempfile::tempdir().unwrap();
        write_plugin(
            proj.path(),
            "@onde/demo",
            "aarch64-apple-darwin",
            Some("lib/libdemo.dylib"),
        );
        fs::write(
            proj.path().join("onde.plugins.json"),
            r#"{"format":"onde-plugin-set/1","plugins":{"@onde/demo":"0.1.0"}}"#,
        )
        .unwrap();

        let plugins = discover(&DiscoverOptions {
            project_root: proj.path().to_path_buf(),
            target: "aarch64-apple-darwin".to_owned(),
            auto_discover: true,
            explicit: Vec::new(),
        })
        .expect("discover succeeds");
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].id, "@onde/demo");

        let out = tempfile::tempdir().unwrap();
        let staged = stage_plugins(&plugins, out.path(), true).expect("stage binary-only");
        assert_eq!(staged.files_copied, 2);
        assert_eq!(staged.native_binaries.len(), 1);
        assert!(out
            .path()
            .join("onde-plugins/@onde/demo/onde.plugin.json")
            .is_file());
        assert!(out
            .path()
            .join("onde-plugins/@onde/demo/lib/libdemo.dylib")
            .is_file());
        assert!(!out.path().join("onde-plugins/@onde/demo/index.js").exists());
        assert!(!out
            .path()
            .join("onde-plugins/@onde/demo/package.json")
            .exists());
    }

    #[test]
    fn rejects_target_mismatch_at_discovery_time() {
        let proj = tempfile::tempdir().unwrap();
        write_plugin(proj.path(), "@onde/demo", "x86_64-unknown-linux-gnu", None);
        fs::write(
            proj.path().join("onde.plugins.json"),
            r#"{"format":"onde-plugin-set/1","plugins":{"@onde/demo":"0.1.0"}}"#,
        )
        .unwrap();

        let err = discover(&DiscoverOptions {
            project_root: proj.path().to_path_buf(),
            target: "aarch64-apple-darwin".to_owned(),
            auto_discover: true,
            explicit: Vec::new(),
        })
        .unwrap_err();
        assert!(err.contains("does not match build target"), "{err}");
    }

    #[test]
    fn resolves_short_name_and_flags_ambiguity() {
        let p1 = DiscoveredPlugin {
            id: "@onde/gui".to_owned(),
            dir: PathBuf::from("/p/@onde/gui"),
            entry: PathBuf::from("/p/@onde/gui/index.js"),
            target: "any".to_owned(),
            native_dylib: None,
            wasm_module: None,
        };
        let p2 = DiscoveredPlugin {
            id: "@other/gui".to_owned(),
            dir: PathBuf::from("/p/@other/gui"),
            entry: PathBuf::from("/p/@other/gui/index.js"),
            target: "any".to_owned(),
            native_dylib: None,
            wasm_module: None,
        };

        assert_eq!(
            resolve_specifier(std::slice::from_ref(&p1), "gui").unwrap(),
            Some(PathBuf::from("/p/@onde/gui/index.js"))
        );
        assert_eq!(
            resolve_specifier(&[p1.clone(), p2.clone()], "@other/gui").unwrap(),
            Some(PathBuf::from("/p/@other/gui/index.js"))
        );
        let err = resolve_specifier(&[p1, p2], "gui").unwrap_err();
        assert!(err.contains("ambiguous plugin specifier"), "{err}");
    }
}
