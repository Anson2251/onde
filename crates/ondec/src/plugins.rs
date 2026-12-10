//! Plugin discovery, build-time validation, and staging for `ondec` (ADR-0012 §9).
//!
//! Validation happens once here, at build/bundle time. The compiled app performs zero extra
//! target/hash/manifest validation at runtime: it simply calls `onde:plugin.resolve(id)` /
//! `onde:plugin.manifest(id)` against `<exe-dir>/onde-plugins/` and opens the staged binary.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use ln_modules::{is_valid_plugin_id, Kind, PluginRoot, Resolution, Resolver};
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
                    if !is_valid_plugin_id(id) {
                        return Err(format!("{}: invalid plugin id {id:?}", set_path.display()));
                    }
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
            if !is_valid_plugin_id(&id) {
                return Err(format!(
                    "{}: invalid plugin name {id:?}",
                    candidate.join("onde.plugin.json").display()
                ));
            }
            selected.insert(id, candidate);
        } else {
            if !is_valid_plugin_id(spec) {
                return Err(format!(
                    "invalid --plugin specifier {spec:?}: not a plugin directory and not a valid plugin id"
                ));
            }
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
    validate_plugin_with_version(id, dir, target, env!("CARGO_PKG_VERSION"))
}

fn validate_plugin_with_version(
    id: &str,
    dir: &Path,
    target: &str,
    onde_version: &str,
) -> Result<DiscoveredPlugin, String> {
    if !is_valid_plugin_id(id) {
        return Err(format!("invalid plugin id {id:?}"));
    }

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

    let version = manifest
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{}: missing \"version\" field", manifest_path.display()))?;
    if parse_semver_strict(version).is_none() {
        return Err(format!(
            "{}: invalid semver \"version\" {version:?}",
            manifest_path.display()
        ));
    }

    let pkg_path = dir.join("package.json");
    if pkg_path.is_file() {
        let pkg_raw = fs::read_to_string(&pkg_path)
            .map_err(|err| format!("cannot read {}: {err}", pkg_path.display()))?;
        let pkg: Value = serde_json::from_str(&pkg_raw)
            .map_err(|err| format!("invalid JSON in {}: {err}", pkg_path.display()))?;
        let pkg_obj = pkg
            .as_object()
            .ok_or_else(|| format!("{}: package.json must be a JSON object", pkg_path.display()))?;
        if let Some(pkg_name) = pkg_obj.get("name") {
            if pkg_name.as_str() != Some(manifest_name) {
                return Err(format!(
                    "{}: package.json name ({pkg_name}) disagrees with onde.plugin.json name ({manifest_name:?})",
                    pkg_path.display()
                ));
            }
        }
        if let Some(pkg_version) = pkg_obj.get("version") {
            if pkg_version.as_str() != Some(version) {
                return Err(format!(
                    "{}: package.json version ({pkg_version}) disagrees with onde.plugin.json version ({version:?})",
                    pkg_path.display()
                ));
            }
        }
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

    if let Some(engines_val) = manifest.get("engines") {
        let engines_obj = engines_val
            .as_object()
            .ok_or_else(|| format!("{}: \"engines\" must be an object", manifest_path.display()))?;
        if let Some(onde_val) = engines_obj.get("onde") {
            let range = onde_val.as_str().ok_or_else(|| {
                format!(
                    "{}: \"engines.onde\" must be a semver range string",
                    manifest_path.display()
                )
            })?;
            let compatible = satisfies_semver_range(onde_version, range).ok_or_else(|| {
                format!(
                    "{}: invalid \"engines.onde\" semver range {range:?}",
                    manifest_path.display()
                )
            })?;
            if !compatible {
                return Err(format!(
                    "plugin '{id}@{version}' requires onde {range}, but this toolchain is {onde_version}"
                ));
            }
        }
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

    if plugin_target == "any" {
        if manifest.pointer("/artifacts/native").is_some() {
            return Err(format!(
                "{}: target \"any\" is not allowed when artifacts.native is declared",
                manifest_path.display()
            ));
        }
        if let Some(native_file) = find_native_binary(dir, dir)? {
            return Err(format!(
                "{}: target \"any\" is not allowed when the plugin contains a native binary ({native_file})",
                manifest_path.display()
            ));
        }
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

fn has_native_binary_extension(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".dylib") || lower.ends_with(".dll") || lower.ends_with(".so") {
        return true;
    }
    if let Some((_, suffix)) = lower.rsplit_once(".so.") {
        return !suffix.is_empty()
            && suffix
                .split('.')
                .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()));
    }
    false
}

fn find_native_binary(root: &Path, dir: &Path) -> Result<Option<String>, String> {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|err| format!("cannot read {}: {err}", dir.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("cannot read {}: {err}", dir.display()))?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let name = entry.file_name();
        if name == ".build" || name == ".git" || name == "node_modules" {
            continue;
        }
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|err| format!("cannot stat {}: {err}", path.display()))?;
        if file_type.is_dir() {
            if let Some(found) = find_native_binary(root, &path)? {
                return Ok(Some(found));
            }
        } else if file_type.is_file() || file_type.is_symlink() {
            let fname = name.to_string_lossy();
            if has_native_binary_extension(&fname) {
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/");
                return Ok(Some(rel));
            }
        }
    }
    Ok(None)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Semver {
    major: u64,
    minor: u64,
    patch: u64,
    has_minor: bool,
    has_patch: bool,
    pre: String,
}

fn parse_semver_strict(input: &str) -> Option<Semver> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    let s = s.split_once('+').map(|(before, _)| before).unwrap_or(s);
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => {
            if p.is_empty()
                || !p.split('.').all(|part| {
                    !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
            {
                return None;
            }
            (c, p.to_owned())
        }
        None => (s, String::new()),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let parse_num = |seg: &str| -> Option<u64> {
        if seg.is_empty()
            || !seg.bytes().all(|b| b.is_ascii_digit())
            || (seg.len() > 1 && seg.starts_with('0'))
        {
            return None;
        }
        seg.parse().ok()
    };
    Some(Semver {
        major: parse_num(parts[0])?,
        minor: parse_num(parts[1])?,
        patch: parse_num(parts[2])?,
        has_minor: true,
        has_patch: true,
        pre,
    })
}

fn parse_semver_loose(input: &str) -> Option<Semver> {
    let s = input.trim();
    let s = s.strip_prefix('v').unwrap_or(s);
    if s.is_empty() {
        return None;
    }
    let s = s.split_once('+').map(|(before, _)| before).unwrap_or(s);
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => {
            if p.is_empty()
                || !p.split('.').all(|part| {
                    !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
            {
                return None;
            }
            (c, p.to_owned())
        }
        None => (s, String::new()),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let parse_num = |seg: &str| -> Option<u64> {
        if seg.is_empty() || !seg.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        seg.parse().ok()
    };
    let major = parse_num(parts[0])?;
    let minor = if parts.len() >= 2 {
        parse_num(parts[1])?
    } else {
        0
    };
    let patch = if parts.len() >= 3 {
        parse_num(parts[2])?
    } else {
        0
    };
    Some(Semver {
        major,
        minor,
        patch,
        has_minor: parts.len() >= 2,
        has_patch: parts.len() >= 3,
        pre,
    })
}

fn compare_semver(a: &Semver, b: &Semver) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match a
        .major
        .cmp(&b.major)
        .then(a.minor.cmp(&b.minor))
        .then(a.patch.cmp(&b.patch))
    {
        Ordering::Equal => {}
        non_eq => return non_eq,
    }
    if a.pre == b.pre {
        return Ordering::Equal;
    }
    if a.pre.is_empty() {
        return Ordering::Greater;
    }
    if b.pre.is_empty() {
        return Ordering::Less;
    }
    let a_parts: Vec<&str> = a.pre.split('.').collect();
    let b_parts: Vec<&str> = b.pre.split('.').collect();
    for (ap, bp) in a_parts.iter().zip(b_parts.iter()) {
        if ap == bp {
            continue;
        }
        let a_num = ap.bytes().all(|c| c.is_ascii_digit());
        let b_num = bp.bytes().all(|c| c.is_ascii_digit());
        match (a_num, b_num) {
            (true, true) => {
                let a_trimmed = ap.trim_start_matches('0');
                let b_trimmed = bp.trim_start_matches('0');
                let ord = a_trimmed
                    .len()
                    .cmp(&b_trimmed.len())
                    .then_with(|| a_trimmed.cmp(b_trimmed));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (true, false) => return Ordering::Less,
            (false, true) => return Ordering::Greater,
            (false, false) => return ap.cmp(bp),
        }
    }
    a_parts.len().cmp(&b_parts.len())
}

fn eval_comparator(ver: &Semver, token: &str) -> Option<bool> {
    if matches!(token, "*" | "x" | "X") {
        return Some(true);
    }
    let (op, rest) = if let Some(r) = token.strip_prefix(">=") {
        (">=", r)
    } else if let Some(r) = token.strip_prefix("<=") {
        ("<=", r)
    } else if let Some(r) = token.strip_prefix('>') {
        (">", r)
    } else if let Some(r) = token.strip_prefix('<') {
        ("<", r)
    } else if let Some(r) = token.strip_prefix('^') {
        ("^", r)
    } else if let Some(r) = token.strip_prefix('~') {
        ("~", r)
    } else if let Some(r) = token.strip_prefix('=') {
        ("=", r)
    } else {
        ("=", token)
    };
    let target = parse_semver_loose(rest)?;
    let cmp = compare_semver(ver, &target);
    match op {
        "^" => {
            if cmp.is_lt() {
                return Some(false);
            }
            let upper = if target.major > 0 {
                Semver {
                    major: target.major + 1,
                    minor: 0,
                    patch: 0,
                    has_minor: true,
                    has_patch: true,
                    pre: String::new(),
                }
            } else if target.minor > 0 {
                Semver {
                    major: 0,
                    minor: target.minor + 1,
                    patch: 0,
                    has_minor: true,
                    has_patch: true,
                    pre: String::new(),
                }
            } else {
                Semver {
                    major: 0,
                    minor: 0,
                    patch: target.patch + 1,
                    has_minor: true,
                    has_patch: true,
                    pre: String::new(),
                }
            };
            Some(compare_semver(ver, &upper).is_lt())
        }
        "~" => {
            if cmp.is_lt() {
                return Some(false);
            }
            let upper = if target.has_minor {
                Semver {
                    major: target.major,
                    minor: target.minor + 1,
                    patch: 0,
                    has_minor: true,
                    has_patch: true,
                    pre: String::new(),
                }
            } else {
                Semver {
                    major: target.major + 1,
                    minor: 0,
                    patch: 0,
                    has_minor: true,
                    has_patch: true,
                    pre: String::new(),
                }
            };
            Some(compare_semver(ver, &upper).is_lt())
        }
        ">=" => Some(!cmp.is_lt()),
        "<=" => Some(!cmp.is_gt()),
        ">" => Some(cmp.is_gt()),
        "<" => Some(cmp.is_lt()),
        "=" => Some(cmp.is_eq()),
        _ => None,
    }
}

/// Returns `None` if `range` has invalid semver range syntax, otherwise `Some(matches)`.
fn satisfies_semver_range(version: &str, range: &str) -> Option<bool> {
    let ver = parse_semver_loose(version)?;
    let trimmed = range.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut matched_any = false;
    for branch in trimmed.split("||") {
        let tokens: Vec<&str> = branch.split_whitespace().collect();
        if tokens.is_empty() {
            return None;
        }
        let mut branch_ok = true;
        for token in tokens {
            if !eval_comparator(&ver, token)? {
                branch_ok = false;
            }
        }
        if branch_ok {
            matched_any = true;
        }
    }
    Some(matched_any)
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
///
/// Supports both standard `<root>/<id>` installations and arbitrary `--plugin /path/to/custom-dir`
/// directories whose folder name does not match `manifest.name`.
fn resolve_plugin_entry(id: &str, dir: &Path) -> Result<PathBuf, String> {
    // Fast path 1: directory already sits at `<root>/<id>`.
    let direct_root = if let Some((scope, pkg)) = id.split_once('/') {
        let pkg_matches = dir.file_name().and_then(|n| n.to_str()) == Some(pkg);
        let scope_matches = dir
            .parent()
            .and_then(Path::file_name)
            .and_then(|n| n.to_str())
            == Some(scope);
        if pkg_matches && scope_matches {
            dir.parent().and_then(Path::parent).map(|r| (r, id))
        } else {
            None
        }
    } else if dir.file_name().and_then(|n| n.to_str()) == Some(id) {
        dir.parent().map(|r| (r, id))
    } else {
        None
    };

    if let Some((root_dir, lookup_id)) = direct_root {
        return resolve_entry_under_root(root_dir, lookup_id, id);
    }

    // Fast path 2: arbitrary folder whose basename is itself a valid unscoped plugin ID.
    if let (Some(parent), Some(folder_name)) =
        (dir.parent(), dir.file_name().and_then(|n| n.to_str()))
    {
        if is_valid_plugin_id(folder_name) && !folder_name.starts_with('@') {
            return resolve_entry_under_root(parent, folder_name, id);
        }
    }

    // General fallback: directory has an arbitrary basename (e.g. spaces/uppercase). Anchor a
    // temporary symlink `<tmp>/plugin -> dir` so `ln-modules` runs its full `exports`/`main`
    // package resolution algorithm, then canonicalize back to the real file inside `dir`.
    #[cfg(unix)]
    {
        let tmp = tempfile::Builder::new()
            .prefix("ondec-plugin-resolve-")
            .tempdir()
            .map_err(|err| format!("cannot create temp dir to resolve plugin '{id}': {err}"))?;
        let link = tmp.path().join("plugin");
        std::os::unix::fs::symlink(dir, &link)
            .map_err(|err| format!("cannot link plugin directory {}: {err}", dir.display()))?;
        let resolved = resolve_entry_under_root(tmp.path(), "plugin", id)?;
        Ok(resolved.canonicalize().unwrap_or(resolved))
    }

    #[cfg(not(unix))]
    {
        let resolver = Resolver::new(dir);
        let from = dir.join("__entry__.js");
        let resolved = resolver
            .resolve("./", &from, Kind::Require)
            .map_err(|err| format!("cannot resolve entry for plugin '{id}': {}", err.message))?;
        match resolved {
            Resolution::File { path, .. } => Ok(path),
            _ => Err(format!(
                "plugin '{id}' did not resolve to a JavaScript file"
            )),
        }
    }
}

fn resolve_entry_under_root(
    root_dir: &Path,
    lookup_id: &str,
    display_id: &str,
) -> Result<PathBuf, String> {
    let resolver = Resolver::with_plugin_roots(
        root_dir,
        vec![PluginRoot {
            dir: root_dir.to_path_buf(),
            builtin: false,
        }],
    );
    let spec = format!("onde:plugin/{lookup_id}");
    let from = root_dir.join("__entry__.js");

    let resolved = resolver
        .resolve(&spec, &from, Kind::Require)
        .or_else(|_| resolver.resolve(&spec, &from, Kind::Import))
        .map_err(|err| {
            format!(
                "cannot resolve entry for plugin '{display_id}': {}",
                err.message
            )
        })?;

    match resolved {
        Resolution::File { path, .. } => Ok(path),
        _ => Err(format!(
            "plugin '{display_id}' did not resolve to a JavaScript file"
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

/// Validate that a symlink at `link_path` pointing to `link_target` stays strictly inside `root`.
///
/// Rejects absolute targets, lexical `..` escapes, and chained symlinks whose canonical target
/// leaves `canonical_root`.
pub(crate) fn validate_symlink_within_root(
    root: &Path,
    canonical_root: &Path,
    link_path: &Path,
    link_target: &Path,
) -> Result<(), String> {
    if link_target.is_absolute() {
        return Err(format!(
            "refusing symlink {} -> {}: absolute symlink target escapes {}",
            link_path.display(),
            link_target.display(),
            root.display()
        ));
    }

    let rel_parent = link_path
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .ok_or_else(|| {
            format!(
                "symlink {} is outside root {}",
                link_path.display(),
                root.display()
            )
        })?;

    let mut stack: Vec<&std::ffi::OsStr> = Vec::new();
    for comp in rel_parent.components() {
        if let Component::Normal(c) = comp {
            stack.push(c);
        }
    }
    for comp in link_target.components() {
        match comp {
            Component::Normal(c) => stack.push(c),
            Component::CurDir => {}
            Component::ParentDir => {
                if stack.pop().is_none() {
                    return Err(format!(
                        "refusing symlink {} -> {}: target escapes {}",
                        link_path.display(),
                        link_target.display(),
                        root.display()
                    ));
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!(
                    "refusing symlink {} -> {}: target escapes {}",
                    link_path.display(),
                    link_target.display(),
                    root.display()
                ));
            }
        }
    }

    // If the symlink target resolves on disk, also verify its canonical path stays inside
    // `canonical_root` (catches chained symlinks that bounce outside).
    if let Ok(canonical_target) = fs::canonicalize(link_path) {
        if !canonical_target.starts_with(canonical_root) {
            return Err(format!(
                "refusing symlink {} -> {}: resolved target {} escapes {}",
                link_path.display(),
                link_target.display(),
                canonical_target.display(),
                canonical_root.display()
            ));
        }
    }

    Ok(())
}

pub(crate) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    let canonical_root = src
        .canonicalize()
        .map_err(|err| format!("cannot resolve {}: {err}", src.display()))?;
    copy_dir_recursive_within(src, &canonical_root, src, dst)
}

fn copy_dir_recursive_within(
    src_root: &Path,
    canonical_root: &Path,
    src: &Path,
    dst: &Path,
) -> Result<usize, String> {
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
        if file_type.is_symlink() {
            let target = fs::read_link(&src_path)
                .map_err(|err| format!("cannot read symlink {}: {err}", src_path.display()))?;
            validate_symlink_within_root(src_root, canonical_root, &src_path, &target)?;
            copy_symlink(&src_path, &target, &dst_path)?;
            count += 1;
        } else if file_type.is_dir() {
            count += copy_dir_recursive_within(src_root, canonical_root, &src_path, &dst_path)?;
        } else if file_type.is_file() {
            copy_file_preserving_mode(&src_path, &dst_path)?;
            count += 1;
        }
    }
    Ok(count)
}

fn copy_symlink(src_path: &Path, target: &Path, dst_path: &Path) -> Result<(), String> {
    if let Some(parent) = dst_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("cannot create {}: {err}", parent.display()))?;
    }
    if fs::symlink_metadata(dst_path).is_ok() {
        let _ = fs::remove_file(dst_path);
    }
    #[cfg(unix)]
    {
        let _ = src_path;
        std::os::unix::fs::symlink(target, dst_path).map_err(|err| {
            format!(
                "cannot create symlink {} -> {}: {err}",
                dst_path.display(),
                target.display()
            )
        })?;
        Ok(())
    }
    #[cfg(windows)]
    {
        let res = if src_path.is_dir() {
            std::os::windows::fs::symlink_dir(target, dst_path)
        } else {
            std::os::windows::fs::symlink_file(target, dst_path)
        };
        if res.is_ok() {
            return Ok(());
        }
        // Fallback when Windows symlink creation lacks privileges: materialize regular file.
        if src_path.is_file() {
            return copy_file_preserving_mode(src_path, dst_path);
        }
        Err(format!(
            "cannot create symlink {} -> {}: {}",
            dst_path.display(),
            target.display(),
            res.unwrap_err()
        ))
    }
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
            format!(
                r#"{{"format":"onde-plugin/1","name":"{id}","version":"0.1.0","target":"{target}"{artifacts}}}"#
            ),
        )
        .unwrap();
        fs::write(
            dir.join("package.json"),
            format!(r#"{{"name":"{id}","version":"0.1.0","main":"index.js"}}"#),
        )
        .unwrap();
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

    #[test]
    fn rejects_path_traversal_plugin_id_in_onde_plugins_json() {
        let proj = tempfile::tempdir().unwrap();
        fs::write(
            proj.path().join("onde.plugins.json"),
            r#"{"format":"onde-plugin-set/1","plugins":{"../../outside":"0.1.0"}}"#,
        )
        .unwrap();
        let err = discover(&DiscoverOptions {
            project_root: proj.path().to_path_buf(),
            target: "aarch64-apple-darwin".to_owned(),
            auto_discover: true,
            explicit: Vec::new(),
        })
        .unwrap_err();
        assert!(err.contains("invalid plugin id"), "{err}");
    }

    #[test]
    fn enforces_onde_plugin_1_invariants() {
        let proj = tempfile::tempdir().unwrap();

        // 1. target: "any" with declared artifacts.native is rejected.
        write_plugin(proj.path(), "bad-any-decl", "any", Some("lib/libx.dylib"));
        let err = validate_plugin(
            "bad-any-decl",
            &proj.path().join("plugins/bad-any-decl"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("target \"any\""), "{err}");

        // 2. target: "any" with undeclared native binary file on disk is rejected.
        write_plugin(proj.path(), "bad-any-file", "any", None);
        fs::write(proj.path().join("plugins/bad-any-file/hidden.so.1"), b"ELF").unwrap();
        let err = validate_plugin(
            "bad-any-file",
            &proj.path().join("plugins/bad-any-file"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("native binary"), "{err}");

        // 3. Invalid or missing version is rejected.
        write_plugin(proj.path(), "bad-ver", "any", None);
        fs::write(
            proj.path().join("plugins/bad-ver/onde.plugin.json"),
            r#"{"format":"onde-plugin/1","name":"bad-ver","version":"not-semver","target":"any"}"#,
        )
        .unwrap();
        let err = validate_plugin(
            "bad-ver",
            &proj.path().join("plugins/bad-ver"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("version"), "{err}");

        // 4. package.json name/version disagreement is rejected.
        write_plugin(proj.path(), "pkg-mismatch", "any", None);
        fs::write(
            proj.path().join("plugins/pkg-mismatch/package.json"),
            r#"{"name":"other-name","version":"0.1.0","main":"index.js"}"#,
        )
        .unwrap();
        let err = validate_plugin(
            "pkg-mismatch",
            &proj.path().join("plugins/pkg-mismatch"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("disagrees"), "{err}");

        fs::write(
            proj.path().join("plugins/pkg-mismatch/package.json"),
            r#"{"name":"pkg-mismatch","version":"9.9.9","main":"index.js"}"#,
        )
        .unwrap();
        let err = validate_plugin(
            "pkg-mismatch",
            &proj.path().join("plugins/pkg-mismatch"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("disagrees"), "{err}");

        // 5. engines.onde invalid format and incompatible range are rejected.
        write_plugin(proj.path(), "bad-engine", "any", None);
        fs::write(
            proj.path().join("plugins/bad-engine/onde.plugin.json"),
            r#"{"format":"onde-plugin/1","name":"bad-engine","version":"0.1.0","target":"any","engines":{"onde":"not a range"}}"#,
        )
        .unwrap();
        let err = validate_plugin(
            "bad-engine",
            &proj.path().join("plugins/bad-engine"),
            "aarch64-apple-darwin",
        )
        .unwrap_err();
        assert!(err.contains("engines.onde"), "{err}");

        fs::write(
            proj.path().join("plugins/bad-engine/onde.plugin.json"),
            r#"{"format":"onde-plugin/1","name":"bad-engine","version":"0.1.0","target":"any","engines":{"onde":">=99.0.0"}}"#,
        )
        .unwrap();
        let err = validate_plugin_with_version(
            "bad-engine",
            &proj.path().join("plugins/bad-engine"),
            "aarch64-apple-darwin",
            "0.1.0",
        )
        .unwrap_err();
        assert!(err.contains("requires onde >=99.0.0"), "{err}");
    }

    #[test]
    fn resolves_explicit_plugin_from_custom_directory_name() {
        let proj = tempfile::tempdir().unwrap();
        let custom_dir = proj.path().join("My Custom Checkout");
        fs::create_dir_all(&custom_dir).unwrap();
        fs::write(
            custom_dir.join("onde.plugin.json"),
            r#"{"format":"onde-plugin/1","name":"@acme/custom","version":"1.0.0","target":"any"}"#,
        )
        .unwrap();
        fs::write(
            custom_dir.join("package.json"),
            r#"{"name":"@acme/custom","version":"1.0.0","exports":{".":"./entry.js"}}"#,
        )
        .unwrap();
        fs::write(custom_dir.join("entry.js"), "module.exports = { ok: 1 };\n").unwrap();

        let plugins = discover(&DiscoverOptions {
            project_root: proj.path().to_path_buf(),
            target: "aarch64-apple-darwin".to_owned(),
            auto_discover: false,
            explicit: vec![custom_dir.display().to_string()],
        })
        .expect("custom dir resolves via manifest.name");
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].id, "@acme/custom");
        assert!(plugins[0].entry.ends_with("entry.js"));
        assert!(plugins[0].entry.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn copy_dir_recursive_preserves_safe_symlinks_and_rejects_escapes() {
        use std::os::unix::fs::symlink;

        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        fs::create_dir_all(src.join("lib")).unwrap();
        fs::write(src.join("lib/libfoo.1.dylib"), b"DYLIB").unwrap();
        symlink("libfoo.1.dylib", src.join("lib/libfoo.dylib")).unwrap();

        let dst = tmp.path().join("dst");
        let count = copy_dir_recursive(&src, &dst).expect("safe relative symlink copies");
        assert_eq!(count, 2);
        let meta = fs::symlink_metadata(dst.join("lib/libfoo.dylib")).unwrap();
        assert!(meta.file_type().is_symlink());
        assert_eq!(
            fs::read_link(dst.join("lib/libfoo.dylib")).unwrap(),
            PathBuf::from("libfoo.1.dylib")
        );

        // Escaping relative symlink must fail.
        let bad_rel = tmp.path().join("bad-rel");
        fs::create_dir_all(&bad_rel).unwrap();
        symlink("../../outside", bad_rel.join("escape")).unwrap();
        let err = copy_dir_recursive(&bad_rel, &tmp.path().join("dst-bad-rel")).unwrap_err();
        assert!(err.contains("escapes"), "{err}");

        // Absolute symlink must fail.
        let bad_abs = tmp.path().join("bad-abs");
        fs::create_dir_all(&bad_abs).unwrap();
        symlink("/etc/passwd", bad_abs.join("abs")).unwrap();
        let err = copy_dir_recursive(&bad_abs, &tmp.path().join("dst-bad-abs")).unwrap_err();
        assert!(err.contains("escapes"), "{err}");
    }
}
