//! A file-level bytecode cache for user CommonJS files.
//!
//! # Where the design sits, and why
//!
//! - **Keyed by content and name.** QuickJS bytecode is not a function of the source alone:
//!   `JS_Eval` serializes the filename into the script's debug info, and stack frames print it.
//!   So the key is `xxh3-128(kind, filename, source)`; identical content at two paths gets two
//!   entries, and a hit can never hand one file's frames to another.
//! - **Keyed by the engine, not by onde's version.** Bytecode is readable only by the engine that
//!   wrote it (`BC_VERSION`, atom table, byte order); [`ln_engine::engine_stamp`] is that identity.
//!   It names the directory and is repeated in the header, so a different engine never opens an
//!   entry and a renamed one is refused.
//! - **Writers lock, readers do not.** An entry is immutable once it appears and is published by
//!   `rename`, so a reader that races a writer sees either no file or a complete one. The only
//!   lock is an advisory exclusive `flock` around the write: it stops two processes from rewriting
//!   the same entry, and lets the second notice the first one's work instead of overwriting it.
//! - **Everything is best effort.** A cache that cannot be created, read, written or validated is
//!   a miss; it never becomes a failed script.
//! - **The directory is executable content.** quickjs.h warns that adversarial bytecode can corrupt
//!   the engine, so the root must be a directory this user owns with no group or world access.
//!   Anything else disables the cache rather than trusting it.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use xxhash_rust::xxh3::{xxh3_64, Xxh3};

/// Identifies the header layout and the compile path that produced an entry. Bump it when
/// `cjs_wrapper`, the `evalCjs` flags or this header change: the key is the source, and none of
/// those are part of it.
const FORMAT: u16 = 2;
const MAGIC: &[u8; 8] = b"ONDEBC01";
/// `1` = a compiled CommonJS wrapper (a global script). Modules will be another kind.
const KIND_CJS: u8 = 1;
/// Byte 11 compression flag: `0` = raw bytecode, `1` = LZ4 raw block (`payload_len` = uncompressed size).
const FLAG_RAW: u8 = 0;
const FLAG_LZ4: u8 = 1;
/// Below this size a lookup costs about what the parse does, and caching `node_modules` noise
/// would fill the directory for nothing.
const MIN_SOURCE: usize = 4096;
/// Bytes of the source kept in the file name. With the 128-bit key this makes a collision
/// non-actionable: two sources would have to collide on both the whole digest and the opening.
const PREFIX_BYTES: usize = 16;
/// `magic + format + kind + reserved + source_len + payload_len + stamp_len`, before the stamp.
const HEADER_LEN: usize = 8 + 2 + 1 + 1 + 8 + 8 + 2;

/// One process's view of the shared cache directory.
pub(crate) struct CompileCache {
    root: PathBuf,
    /// `xxh3_64(engine_stamp())`: the engine identity in the path, so a foreign entry is never
    /// even opened.
    stamp: String,
}

impl CompileCache {
    /// The cache named by `ONDE_COMPILE_CACHE`, or `None` when it is unset or unusable.
    pub(crate) fn from_env() -> Option<CompileCache> {
        let root = PathBuf::from(std::env::var_os("ONDE_COMPILE_CACHE")?);
        if root.as_os_str().is_empty() {
            return None;
        }
        prepare(&root).ok()?;
        Some(CompileCache {
            root,
            stamp: format!("{:016x}", xxh3_64(ln_engine::engine_stamp().as_bytes())),
        })
    }

    /// Bytecode for `source` compiled as `filename`, or `None` on any kind of miss.
    pub(crate) fn get(&self, filename: &str, source: &str) -> Option<Vec<u8>> {
        if !worth_caching(filename, source) {
            return None;
        }
        let mut bytes = fs::read(self.entry(filename, source)).ok()?;
        let header = decode(&self.stamp, source.len(), &bytes)?;
        if header.compressed {
            let out = lz4_flex::block::decompress(&bytes[header.offset..], header.uncompressed_len)
                .ok()?;
            return (out.len() == header.uncompressed_len).then_some(out);
        }
        // Move the payload to the front instead of allocating a second copy of a blob that can be
        // ten megabytes; the entry has already been checked, so this is one memmove.
        bytes.drain(..header.offset);
        Some(bytes)
    }

    /// Publish `bytecode` for `source`. Failures are ignored: the caller already compiled it.
    pub(crate) fn put(&self, filename: &str, source: &str, bytecode: &[u8]) {
        if !worth_caching(filename, source) {
            return;
        }
        let _ = self.store(filename, source, bytecode);
    }

    fn entry(&self, filename: &str, source: &str) -> PathBuf {
        self.root.join(&self.stamp).join(format!(
            "{}-{}.obc",
            key(filename, source),
            prefix(source)
        ))
    }

    fn store(&self, filename: &str, source: &str, bytecode: &[u8]) -> io::Result<()> {
        let entry = self.entry(filename, source);
        let dir = entry
            .parent()
            .ok_or_else(|| io::Error::other("cache entry has no parent"))?;
        create_private_dir(dir)?;

        // The one lock: writers serialize, readers never block. Holding it across the existence
        // check is what lets the second writer notice the first one's entry instead of rewriting
        // identical bytes.
        let lock = lock_path(&entry);
        let lock_file = private_options()
            .create(true)
            .read(true)
            .write(true)
            .open(&lock)?;
        lock_exclusive(&lock_file);

        if let Ok(existing) = fs::read(&entry) {
            if decode(&self.stamp, source.len(), &existing).is_some() {
                return Ok(());
            }
        }

        let compressed = lz4_flex::block::compress(bytecode);
        let (flag, disk_payload): (u8, &[u8]) = if compressed.len() < bytecode.len() {
            (FLAG_LZ4, &compressed)
        } else {
            (FLAG_RAW, bytecode)
        };

        let temp = temp_path(&entry);
        let written = (|| {
            let mut out = private_options().create_new(true).write(true).open(&temp)?;
            out.write_all(&encode_header(
                &self.stamp,
                flag,
                source.len(),
                bytecode.len(),
            ))?;
            out.write_all(disk_payload)?;
            fs::rename(&temp, &entry)
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temp);
        }
        written
    }
}

fn worth_caching(filename: &str, source: &str) -> bool {
    source.len() >= MIN_SOURCE && !filename.starts_with("<onde:")
}

/// The entry's address: the kind and the name are part of the preimage, never the path.
fn key(filename: &str, source: &str) -> String {
    let mut hasher = Xxh3::new();
    hasher.update(b"onde:cjs\0");
    hasher.update(filename.as_bytes());
    hasher.update(b"\0");
    hasher.update(source.as_bytes());
    format!("{:032x}", hasher.digest128())
}

fn prefix(source: &str) -> String {
    use std::fmt::Write as _;

    let mut out = String::with_capacity(PREFIX_BYTES * 2);
    for byte in source.as_bytes().iter().take(PREFIX_BYTES) {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DecodedHeader {
    offset: usize,
    compressed: bool,
    uncompressed_len: usize,
}

fn encode_header(stamp: &str, flag: u8, source_len: usize, payload_len: usize) -> Vec<u8> {
    let stamp = stamp.as_bytes();
    let mut out = Vec::with_capacity(HEADER_LEN + stamp.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&FORMAT.to_le_bytes());
    out.push(KIND_CJS);
    out.push(flag);
    out.extend_from_slice(&(source_len as u64).to_le_bytes());
    out.extend_from_slice(&(payload_len as u64).to_le_bytes());
    out.extend_from_slice(&(stamp.len() as u16).to_le_bytes());
    out.extend_from_slice(stamp);
    out
}

/// The payload's offset and framing, if this header describes an entry for this engine and source.
fn decode(stamp: &str, source_len: usize, bytes: &[u8]) -> Option<DecodedHeader> {
    if bytes.len() < HEADER_LEN || &bytes[..8] != MAGIC {
        return None;
    }
    if u16::from_le_bytes([bytes[8], bytes[9]]) != FORMAT || bytes[10] != KIND_CJS {
        return None;
    }
    let compressed = match bytes[11] {
        FLAG_RAW => false,
        FLAG_LZ4 => true,
        _ => return None,
    };
    let stored_source = u64::from_le_bytes(bytes[12..20].try_into().ok()?);
    if stored_source != source_len as u64 {
        return None;
    }
    let payload_len = usize::try_from(u64::from_le_bytes(bytes[20..28].try_into().ok()?)).ok()?;
    let stamp_len = u16::from_le_bytes([bytes[28], bytes[29]]) as usize;
    let header_len = HEADER_LEN.checked_add(stamp_len)?;
    if bytes.len() < header_len || &bytes[HEADER_LEN..header_len] != stamp.as_bytes() {
        return None;
    }
    if !compressed && bytes.len() - header_len != payload_len {
        return None;
    }
    Some(DecodedHeader {
        offset: header_len,
        compressed,
        uncompressed_len: payload_len,
    })
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn lock_path(entry: &Path) -> PathBuf {
    with_suffix(entry, ".lock")
}

fn temp_path(entry: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let unique = NEXT.fetch_add(1, Ordering::Relaxed);
    with_suffix(entry, &format!(".{}.{}.tmp", std::process::id(), unique))
}

/// Open options for files this module creates: owner-only on unix, plain elsewhere.
#[cfg(unix)]
fn private_options() -> fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.mode(0o600);
    options
}

#[cfg(not(unix))]
fn private_options() -> fs::OpenOptions {
    fs::OpenOptions::new()
}

/// Create a directory only this user can reach.
#[cfg(unix)]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)
}

/// Create the root if needed and refuse one that is not private to this user.
#[cfg(unix)]
fn prepare(root: &Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};

    match fs::symlink_metadata(root) {
        Ok(meta) => {
            if !meta.is_dir() {
                return Err(io::Error::other("cache root is not a directory"));
            }
            let mine = meta.uid() == unsafe { libc::geteuid() };
            let private = meta.mode() & 0o077 == 0;
            if !mine || !private {
                return Err(io::Error::other("cache root is not private to this user"));
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(root)?;
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

#[cfg(not(unix))]
fn prepare(root: &Path) -> io::Result<()> {
    fs::create_dir_all(root)
}

/// Advisory exclusive lock. Correctness does not depend on it — `rename` publishes atomically —
/// only the work of a second writer does; a failure is therefore not an error.
#[cfg(unix)]
fn lock_exclusive(file: &fs::File) {
    use std::os::unix::io::AsRawFd;
    // SAFETY: `file` is open for the duration of the call; `flock` only marks the descriptor's
    // open file description and cannot fail in a way that affects memory.
    unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
}

#[cfg(not(unix))]
fn lock_exclusive(_file: &fs::File) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache(dir: &Path) -> CompileCache {
        CompileCache {
            root: dir.to_path_buf(),
            stamp: format!("{:016x}", xxh3_64(ln_engine::engine_stamp().as_bytes())),
        }
    }

    #[test]
    fn the_key_is_content_and_name_scoped() {
        let base = key("a.js", "x");
        assert_eq!(base, key("a.js", "x"));
        assert_ne!(base, key("b.js", "x"), "the name is part of the key");
        assert_ne!(base, key("a.js", "y"), "the content is part of the key");
        assert_eq!(base.len(), 32);
    }

    #[test]
    fn the_entry_name_carries_the_prefix_and_the_engine() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cache = cache(dir.path());
        let entry = cache.entry("a.js", "hello world, this is a source file");
        let name = entry.file_name().unwrap().to_string_lossy().into_owned();
        // The first 16 bytes, `hello world, thi`, are in the name after the 128-bit key.
        assert!(name.starts_with(&format!(
            "{}-",
            key("a.js", "hello world, this is a source file")
        )));
        assert!(name.contains("-68656c6c6f20776f726c642c20746869"), "{name}");
        assert_eq!(name.len(), 32 + 1 + 32 + 4);
        assert_eq!(
            entry
                .parent()
                .unwrap()
                .file_name()
                .unwrap()
                .to_string_lossy(),
            cache.stamp
        );
    }

    #[test]
    fn tiny_sources_and_builtins_are_not_cached() {
        assert!(!worth_caching("a.js", "x"));
        assert!(!worth_caching("<onde:fs>", &"x".repeat(MIN_SOURCE)));
        assert!(worth_caching("a.js", &"x".repeat(MIN_SOURCE)));
    }

    #[test]
    fn a_header_round_trips_and_rejects_a_foreign_engine() {
        let cache = cache(Path::new("/nonexistent"));
        let header = encode_header(&cache.stamp, FLAG_RAW, 42, 7);
        let mut bytes = header.clone();
        bytes.extend_from_slice(b"payload");
        assert_eq!(
            decode(&cache.stamp, 42, &bytes),
            Some(DecodedHeader {
                offset: header.len(),
                compressed: false,
                uncompressed_len: 7,
            })
        );

        assert!(decode("deadbeefdeadbeef", 42, &bytes).is_none(), "stamp");
        assert!(decode(&cache.stamp, 43, &bytes).is_none(), "source length");
        assert!(
            decode(&cache.stamp, 42, &bytes[..header.len() - 1]).is_none(),
            "truncated"
        );

        let mut truncated = bytes.clone();
        truncated.pop();
        assert!(
            decode(&cache.stamp, 42, &truncated).is_none(),
            "short payload"
        );

        let mut bad_magic = bytes.clone();
        bad_magic[0] ^= 0xff;
        assert!(decode(&cache.stamp, 42, &bad_magic).is_none(), "magic");

        let mut bad_flag = bytes.clone();
        bad_flag[11] = 9;
        assert!(decode(&cache.stamp, 42, &bad_flag).is_none(), "flag");
    }

    #[test]
    fn compressible_bytecode_is_stored_lz4_compressed_and_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cache = cache(dir.path());
        let source = "exports.x = 1;\n".repeat(400);
        let bytecode = b"repeated bytecode pattern ".repeat(400);
        cache.put("bundle.cjs", &source, &bytecode);

        let on_disk = fs::read(cache.entry("bundle.cjs", &source)).expect("disk entry");
        assert!(
            on_disk.len() < bytecode.len() / 2,
            "expected LZ4-compressed cache entry, got {} vs {}",
            on_disk.len(),
            bytecode.len()
        );
        assert_eq!(
            cache.get("bundle.cjs", &source).as_deref(),
            Some(bytecode.as_slice())
        );
    }

    #[test]
    fn a_stored_entry_is_read_back_and_a_foreign_one_is_a_miss() {
        let dir = tempfile::tempdir().expect("tempdir");
        let cache = cache(dir.path());
        let source = "[1, 2, 3].map((n) => n * 2);\n".repeat(200);
        cache.put("app.cjs", &source, b"not really bytecode");
        assert_eq!(
            cache.get("app.cjs", &source).as_deref(),
            Some(&b"not really bytecode"[..])
        );
        assert!(
            cache.get("other.cjs", &source).is_none(),
            "name is in the key"
        );
        assert!(
            cache.get("app.cjs", &source.replace('2', "3")).is_none(),
            "content is in the key"
        );

        // The engine stamp is in the header: an entry written for another engine is a miss.
        let foreign = CompileCache {
            root: dir.path().to_path_buf(),
            stamp: "0000000000000000".to_string(),
        };
        assert!(cache.get("app.cjs", &source).is_some());
        assert!(foreign.get("app.cjs", &source).is_none());
    }

    #[test]
    fn an_unusable_root_disables_the_cache_instead_of_failing() {
        // A regular file where the directory should be.
        let dir = tempfile::tempdir().expect("tempdir");
        let file = dir.path().join("not-a-dir");
        fs::write(&file, b"x").expect("write");
        assert!(prepare(&file).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_world_writable_root_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("cache");
        fs::create_dir(&root).expect("create");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o777)).expect("chmod");
        assert!(prepare(&root).is_err());
    }
}
