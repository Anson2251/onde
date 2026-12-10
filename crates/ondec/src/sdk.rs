//! Finding the SDK: `onde.h` plus one archive per cell.
//!
//! The SDK is two files. `--sdk <dir>` uses an unpacked directory as-is; otherwise the tool looks
//! in a per-version, per-cell cache, downloads from the release URL if it is missing, verifies the
//! SHA-256 from `SHA256SUMS`, and finally checks the archive's **ABI stamp** against the engine
//! linked into this tool. That last check is the one that matters: `ondec` compiles the bytecode,
//! so the archive has to be the same engine, and a stale download is otherwise a mysterious crash
//! at run time.
//!
//! # Why the stamp and not a manifest
//!
//! The stamp is a byte string in the archive's `.rodata` (`ONDE-ABI:1;qjs=…;bc=28;…;`). Scanning
//! for it needs no linker, no symbol table, no disassembler and no knowledge of the target
//! architecture, which is what lets one host tool verify a cross archive. `SHA256SUMS` protects
//! the download in transit; the stamp proves the bytes are the *right* engine.
//!
//! # Downloading
//!
//! HTTPS GETs are delegated to `curl` (`-fsSL`), the same way this repository's `wasi-sdk` build
//! step does. That keeps a TLS stack and an HTTP client out of a build tool whose job is
//! bytecode and `cc`, and `curl` is present on macOS, most Linux distributions, and Windows 10
//! and later. `--sdk <dir>` and a warm cache need no network at all.

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

use ln_abi::{Stamp, PREFIX};
use sha2::{Digest, Sha256};

/// The release URL root, before `/v<version>`.
pub const DEFAULT_SDK_BASE_URL: &str = "https://github.com/Anson2251/onde/releases/download";

/// Every cell in the v1 matrix, in the order the docs list them.
pub const CELLS: [&str; 8] = [
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "aarch64-unknown-linux-gnu",
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-musl",
    "x86_64-unknown-linux-musl",
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
];

/// An unpacked, verified SDK.
#[derive(Debug, Clone)]
pub struct Sdk {
    /// The directory holding the two files.
    pub dir: PathBuf,
    /// `libonde-<tuple>.a` (or `onde-<tuple>.lib`).
    pub archive: PathBuf,
    /// The engine identity the archive carries.
    pub stamp: Stamp,
}

/// Where to look and whether downloading is allowed.
#[derive(Debug, Clone)]
pub struct Options {
    /// `--sdk`: an unpacked directory, used as-is.
    pub dir: Option<PathBuf>,
    /// `--sdk-version`; defaults to this tool's version.
    pub version: String,
    /// `--no-fetch`: fail on a cache miss instead of downloading.
    pub no_fetch: bool,
    /// `--sdk-base-url`, `ONDE_SDK_BASE_URL`, or the release default.
    pub base_url: Option<String>,
}

/// Resolve, and if needed download, the SDK for `target`.
pub fn resolve(target: &crate::target::Target, options: &Options) -> Result<Sdk, String> {
    let dir = match &options.dir {
        Some(dir) => {
            if !dir.is_dir() {
                return Err(format!("--sdk {} is not a directory", dir.display()));
            }
            dir.clone()
        }
        None => {
            let dir = cache_dir(&options.version, target)?;
            if !is_populated(&dir, target) {
                if options.no_fetch {
                    return Err(format!(
                        "no SDK for {} in the cache ({}) and --no-fetch was given\n  \
                         run `ondec sdk install --target {}` on a machine with network access, or \
                         pass --sdk <dir>",
                        target,
                        dir.display(),
                        target
                    ));
                }
                download(&dir, target, options)?;
            }
            dir
        }
    };

    verify(&dir, target)
}

/// Check an unpacked SDK directory and read its engine identity.
pub fn verify(dir: &Path, target: &crate::target::Target) -> Result<Sdk, String> {
    let header = dir.join("onde.h");
    let archive = dir.join(target.archive_name());

    if !header.is_file() {
        return Err(format!("{} is missing onde.h", dir.display()));
    }
    if !archive.is_file() {
        return Err(format!(
            "{} is missing {} (is this SDK for another target?)",
            dir.display(),
            target.archive_name()
        ));
    }

    let sums_path = dir.join("SHA256SUMS");
    if sums_path.is_file() {
        verify_checksum(&sums_path, dir, target)?;
    }

    let bytes =
        fs::read(&archive).map_err(|error| format!("read {}: {error}", archive.display()))?;
    let stamp = scan_stamp(&bytes).ok_or_else(|| {
        format!(
            "{} carries no ABI stamp: not an onde archive, or from a build older than the stamp",
            archive.display()
        )
    })?;

    let engine = ln_engine::engine_stamp_parsed();
    if let Err(mismatch) = engine.check(&stamp) {
        return Err(format!(
            "the SDK archive was built for a different engine, so its bytecode would be unreadable\n  \
             ondec:  {}\n  \
             archive: {}\n  \
             difference: {mismatch}",
            engine.encode(),
            stamp.encode()
        ));
    }
    for warning in engine.warnings(&stamp) {
        eprintln!("ondec: warning: {warning}");
    }

    Ok(Sdk {
        dir: dir.to_path_buf(),
        archive,
        stamp,
    })
}

/// Find the engine identity inside an archive.
///
/// An archive of thin-LTO bitcode still carries the bytes literally (verified), so this is a scan
/// for the prefix followed by a short window parsed by `ln-abi`. It works on any architecture and
/// any object format.
pub fn scan_stamp(bytes: &[u8]) -> Option<Stamp> {
    const WINDOW: usize = 256;
    let needle = PREFIX.as_bytes();
    let mut offset = 0;
    while offset + needle.len() <= bytes.len() {
        let found = find(&bytes[offset..], needle)?;
        let start = offset + found;
        let end = (start + WINDOW).min(bytes.len());
        let window = String::from_utf8_lossy(&bytes[start..end]);
        if let Some(stamp) = Stamp::parse(&window) {
            return Some(stamp);
        }
        offset = start + needle.len();
    }
    None
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// `$ONDE_SDK_CACHE`, else `$XDG_CACHE_HOME/onde/sdk`, else `~/.cache/onde/sdk`.
pub fn cache_root() -> PathBuf {
    if let Some(dir) = env::var_os("ONDE_SDK_CACHE") {
        return PathBuf::from(dir);
    }
    if let Some(dir) = env::var_os("XDG_CACHE_HOME") {
        return PathBuf::from(dir).join("onde").join("sdk");
    }
    if let Some(home) = env::var_os("HOME") {
        return PathBuf::from(home).join(".cache").join("onde").join("sdk");
    }
    env::temp_dir().join("onde").join("sdk")
}

/// `$CACHE/<version>/<tuple>`.
pub fn cache_dir(version: &str, target: &crate::target::Target) -> Result<PathBuf, String> {
    Ok(cache_root().join(version).join(&target.tuple))
}

/// True when a cache directory contains both the header and the target archive.
pub fn is_populated(dir: &Path, target: &crate::target::Target) -> bool {
    dir.join("onde.h").is_file() && dir.join(target.archive_name()).is_file()
}

fn base_url(options: &Options, version: &str) -> String {
    let root = options
        .base_url
        .clone()
        .or_else(|| env::var("ONDE_SDK_BASE_URL").ok())
        .unwrap_or_else(|| DEFAULT_SDK_BASE_URL.to_owned());
    format!("{}/v{version}", root.trim_end_matches('/'))
}

fn download(dir: &Path, target: &crate::target::Target, options: &Options) -> Result<(), String> {
    download_with(dir, target, options, fetch)
}

fn download_with<F>(
    dir: &Path,
    target: &crate::target::Target,
    options: &Options,
    mut fetch_fn: F,
) -> Result<(), String>
where
    F: FnMut(&str, &Path) -> Result<(), String>,
{
    let parent = dir
        .parent()
        .ok_or_else(|| format!("invalid SDK cache directory {}", dir.display()))?;
    fs::create_dir_all(parent).map_err(|error| format!("create {}: {error}", parent.display()))?;

    // Stage all downloads into a sibling temp directory so failed transfers or bad checksums
    // never leave a poisoned or partial cache behind.
    let staging = tempfile::Builder::new()
        .prefix(".sdk-staging-")
        .tempdir_in(parent)
        .map_err(|error| format!("create staging directory in {}: {error}", parent.display()))?;
    let url = base_url(options, &options.version);

    fetch_fn(&format!("{url}/onde.h"), &staging.path().join("onde.h"))?;
    fetch_fn(
        &format!("{url}/{}", target.archive_name()),
        &staging.path().join(target.archive_name()),
    )?;

    // The checksum file is release metadata, not part of the SDK; verify when it is available and
    // refuse a mismatch. A release without it still has the ABI stamp check below.
    let sums_path = staging.path().join("SHA256SUMS");
    match fetch_fn(&format!("{url}/SHA256SUMS"), &sums_path) {
        Ok(()) => verify_checksum(&sums_path, staging.path(), target)?,
        Err(error) => {
            let _ = fs::remove_file(&sums_path);
            eprintln!("ondec: warning: no SHA256SUMS to verify the download ({error})");
        }
    }

    if dir.exists() {
        fs::remove_dir_all(dir)
            .map_err(|error| format!("replace incomplete SDK cache {}: {error}", dir.display()))?;
    }
    let staged_path = staging.keep();
    if let Err(error) = fs::rename(&staged_path, dir) {
        let _ = fs::remove_dir_all(&staged_path);
        return Err(format!("move verified SDK into {}: {error}", dir.display()));
    }
    Ok(())
}

fn fetch(url: &str, destination: &Path) -> Result<(), String> {
    let status = std::process::Command::new("curl")
        .args(["-fsSL", "--retry", "2", "-o"])
        .arg(destination)
        .arg(url)
        .status()
        .map_err(|error| {
            format!(
                "cannot run curl to download the SDK: {error}\n  \
                 install curl, pass --sdk <dir>, or pre-stage the cache with `ondec sdk install`"
            )
        })?;
    if !status.success() {
        return Err(format!("download failed ({status}): {url}"));
    }
    Ok(())
}

/// Parse a `SHA256SUMS` file produced by `shasum -a 256` or `sha256sum`.
///
/// Accepts `<hex>  <file>` (two spaces, text mode), `<hex> *<file>` (space + asterisk, binary
/// mode), and `<hex> <file>` (single space), rejecting malformed lines.
pub fn parse_sha256sums(text: &str) -> Result<BTreeMap<String, String>, String> {
    let mut entries = BTreeMap::new();
    for raw_line in text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let Some((hash, rest)) = line.split_once([' ', '\t']) else {
            return Err(format!("malformed line in SHA256SUMS: {line:?}"));
        };
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("malformed SHA-256 digest in SHA256SUMS: {hash:?}"));
        }
        let file = rest.trim_start_matches([' ', '\t']);
        let file = file.strip_prefix('*').unwrap_or(file);
        if file.is_empty() {
            return Err(format!("missing filename in SHA256SUMS line: {line:?}"));
        }
        entries.insert(file.to_owned(), hash.to_ascii_lowercase());
    }
    Ok(entries)
}

/// Verify the required SDK files (and any other listed files present in `dir`) against `sums`.
pub fn verify_checksum(
    sums: &Path,
    dir: &Path,
    target: &crate::target::Target,
) -> Result<(), String> {
    let text =
        fs::read_to_string(sums).map_err(|error| format!("read {}: {error}", sums.display()))?;
    let parsed = parse_sha256sums(&text)?;

    let archive_name = target.archive_name();
    let required = ["onde.h", archive_name.as_str()];
    for name in required {
        let expected = parsed
            .get(name)
            .ok_or_else(|| format!("SHA256SUMS has no entry for {name}"))?;
        let actual = sha256(&dir.join(name))?;
        if actual != *expected {
            return Err(format!(
                "{name} does not match SHA256SUMS\n  expected {expected}\n  actual   {actual}"
            ));
        }
    }

    // Also verify any other listed bundle files (e.g. `onde`, `ondec`) that are present in `dir`,
    // ignoring entries for other targets in a merged release `SHA256SUMS` and rejecting traversal.
    for (name, expected) in &parsed {
        if required.contains(&name.as_str()) {
            continue;
        }
        let rel = Path::new(name);
        let is_plain_file = rel.components().all(|c| matches!(c, Component::Normal(_)))
            && rel.components().count() == 1;
        if !is_plain_file {
            continue;
        }
        let candidate = dir.join(rel);
        if candidate.is_file() {
            let actual = sha256(&candidate)?;
            if actual != *expected {
                return Err(format!(
                    "{name} does not match SHA256SUMS\n  expected {expected}\n  actual   {actual}"
                ));
            }
        }
    }
    Ok(())
}

/// The SHA-256 of a file, lowercase hex.
pub fn sha256(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    Ok(hex)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_a_stamp_out_of_binary_bytes() {
        let stamp = ln_engine::engine_stamp_parsed();
        let mut archive = b"\x7fELF\x02\x01\x01\x00binary junk".to_vec();
        archive.extend_from_slice(stamp.encode().as_bytes());
        archive.extend_from_slice(&[0u8, 1, 2, 3, 0xff]);
        assert_eq!(scan_stamp(&archive), Some(stamp));
        assert_eq!(scan_stamp(b"no stamp in here"), None);
    }

    #[test]
    fn rejects_a_stamp_from_another_engine() {
        let mut other = ln_engine::engine_stamp_parsed();
        other.bc = 99;
        let mut archive = Vec::new();
        archive.extend_from_slice(other.encode().as_bytes());
        let scanned = scan_stamp(&archive).expect("a stamp is found");
        assert!(ln_engine::engine_stamp_parsed().check(&scanned).is_err());
    }

    #[test]
    fn the_cache_layout_is_version_then_cell() {
        let dir = cache_dir(
            "9.9.9",
            &crate::target::Target::parse("aarch64-apple-darwin").unwrap(),
        )
        .unwrap();
        assert!(
            dir.ends_with("9.9.9/aarch64-apple-darwin"),
            "{}",
            dir.display()
        );
    }

    #[test]
    fn a_missing_sdk_names_the_file_and_the_target() {
        let dir = std::env::temp_dir().join("ondec-sdk-test-empty");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("onde.h"), b"/* header */").unwrap();
        let target = crate::target::Target::parse("aarch64-apple-darwin").unwrap();
        let error = verify(&dir, &target).unwrap_err();
        assert!(error.contains("libonde-aarch64-apple-darwin.a"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn verifies_two_space_binary_star_and_single_space_sha256sums() {
        let dir = tempfile::tempdir().unwrap();
        let target = crate::target::Target::parse("aarch64-apple-darwin").unwrap();
        let header = dir.path().join("onde.h");
        let archive = dir.path().join(target.archive_name());
        fs::write(&header, b"/* header */\n").unwrap();
        fs::write(&archive, b"archive-bytes").unwrap();

        let h_sum = sha256(&header).unwrap();
        let a_sum = sha256(&archive).unwrap();

        // Standard two-space output from `shasum -a 256` / `sha256sum`.
        let sums = dir.path().join("SHA256SUMS");
        fs::write(
            &sums,
            format!("{h_sum}  onde.h\n{a_sum}  {}\n", target.archive_name()),
        )
        .unwrap();
        verify_checksum(&sums, dir.path(), &target).expect("two-space format must pass");

        // Binary-mode `*` prefix (`<hex> *<file>` and `<hex>  *<file>`).
        fs::write(
            &sums,
            format!("{h_sum} *onde.h\n{a_sum}  *{}\n", target.archive_name()),
        )
        .unwrap();
        verify_checksum(&sums, dir.path(), &target).expect("binary * prefix must pass");

        // Single-space format (`<hex> <file>`).
        fs::write(
            &sums,
            format!("{h_sum} onde.h\n{a_sum} {}\n", target.archive_name()),
        )
        .unwrap();
        verify_checksum(&sums, dir.path(), &target).expect("single-space format must pass");
    }

    #[test]
    fn rejects_checksum_mismatch_and_malformed_sha256sums() {
        let dir = tempfile::tempdir().unwrap();
        let target = crate::target::Target::parse("aarch64-apple-darwin").unwrap();
        let header = dir.path().join("onde.h");
        let archive = dir.path().join(target.archive_name());
        fs::write(&header, b"/* header */\n").unwrap();
        fs::write(&archive, b"archive-bytes").unwrap();

        let h_sum = sha256(&header).unwrap();
        let bad_sum = "0".repeat(64);
        let sums = dir.path().join("SHA256SUMS");
        fs::write(
            &sums,
            format!("{h_sum}  onde.h\n{bad_sum}  {}\n", target.archive_name()),
        )
        .unwrap();
        let err = verify_checksum(&sums, dir.path(), &target).unwrap_err();
        assert!(err.contains("does not match SHA256SUMS"), "{err}");

        // Malformed line (short hash) must be rejected.
        fs::write(&sums, "not-a-hash  onde.h\n").unwrap();
        let err = verify_checksum(&sums, dir.path(), &target).unwrap_err();
        assert!(err.contains("malformed"), "{err}");
    }

    #[test]
    fn failed_download_verification_leaves_cache_clean() {
        let root = tempfile::tempdir().unwrap();
        let target = crate::target::Target::parse("aarch64-apple-darwin").unwrap();
        let cache = root.path().join("0.1.0").join(&target.tuple);
        let options = Options {
            dir: None,
            version: "0.1.0".to_owned(),
            no_fetch: false,
            base_url: Some("https://example.invalid".to_owned()),
        };

        let archive_name = target.archive_name();
        let err = download_with(&cache, &target, &options, |url, dest| {
            if url.ends_with("/onde.h") {
                fs::write(dest, b"/* header */").unwrap();
            } else if url.ends_with(&format!("/{archive_name}")) {
                fs::write(dest, b"tampered-archive").unwrap();
            } else if url.ends_with("/SHA256SUMS") {
                let bad = "f".repeat(64);
                fs::write(dest, format!("{bad}  onde.h\n{bad}  {archive_name}\n")).unwrap();
            }
            Ok(())
        })
        .unwrap_err();
        assert!(err.contains("does not match SHA256SUMS"), "{err}");
        assert!(
            !cache.exists(),
            "cache dir must not exist after failed checksum verification"
        );
        assert!(!is_populated(&cache, &target));

        // Partial directory with only onde.h is not considered populated.
        fs::create_dir_all(&cache).unwrap();
        fs::write(cache.join("onde.h"), b"/* partial */").unwrap();
        assert!(!is_populated(&cache, &target));
    }
}
