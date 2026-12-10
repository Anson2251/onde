//! The file-level bytecode cache, through the real binary.
//!
//! `ONDE_COMPILE_CACHE` names a directory; a second process running the same file must read the
//! entry the first one wrote rather than compile again, a damaged entry must fall back to the
//! source and be replaced, and an entry is scoped to the file's path so two identical files keep
//! their own names in stack traces.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn onde(cache: &Path, script: &Path, arg: Option<&str>) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_onde"));
    command.arg(script).env("ONDE_COMPILE_CACHE", cache);
    if let Some(arg) = arg {
        command.arg(arg);
    }
    command.output().expect("spawn onde")
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn code(output: &Output) -> i32 {
    output.status.code().expect("process exited via signal")
}

/// A private directory with a cache and the scripts a test writes into it.
struct Fixture {
    dir: PathBuf,
    cache: PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Fixture {
        use std::sync::atomic::{AtomicU64, Ordering};

        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("onde-cache-{name}-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let cache = dir.join("cache");
        Fixture { dir, cache }
    }

    /// A script above the 4 KiB caching threshold; `marker` is what it prints by default.
    fn script(&self, file: &str, marker: &str) -> PathBuf {
        let body = format!(
            "function bump(n) {{ return n + 1; }}\n\
             if (process.argv[2] === \"throw\") {{ throw new Error(\"boom\"); }}\n\
             if (process.argv[2] === \"name\") {{ console.log(__filename); }}\n\
             else {{ console.log(\"{marker}:\" + bump(1)); }}\n\
             // {padding}\n",
            padding = "x".repeat(5000),
        );
        let path = self.dir.join(file);
        std::fs::write(&path, body).expect("write script");
        path
    }

    fn entries(&self) -> Vec<PathBuf> {
        let mut found = Vec::new();
        collect(&self.cache, &mut found);
        found
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn collect(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "obc") {
            found.push(path);
        }
    }
}

#[test]
fn the_second_process_reads_the_entry_instead_of_rewriting_it() {
    let fixture = Fixture::new("reuse");
    let script = fixture.script("app.cjs", "cold");

    let first = onde(&fixture.cache, &script, None);
    assert_eq!(code(&first), 0);
    assert_eq!(stdout(&first), "cold:2\n");

    let entries = fixture.entries();
    assert_eq!(entries.len(), 1, "one entry for one file: {entries:?}");
    let entry = &entries[0];
    let bytes = std::fs::read(entry).expect("read entry");
    assert_eq!(&bytes[..8], b"ONDEBC01", "the entry carries a header");
    // Bytecode carries no comments, so it is far smaller than the padded source; it must still
    // hold more than the 8-byte magic and the fixed header.
    assert!(bytes.len() > 64, "the entry holds the bytecode");

    #[cfg(unix)]
    let before = {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(entry).expect("metadata");
        (metadata.ino(), metadata.mtime(), metadata.mtime_nsec())
    };

    let second = onde(&fixture.cache, &script, None);
    assert_eq!(code(&second), 0);
    assert_eq!(stdout(&second), "cold:2\n");

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(entry).expect("metadata");
        assert_eq!(
            (metadata.ino(), metadata.mtime(), metadata.mtime_nsec()),
            before,
            "a hit must not rewrite the entry"
        );
    }
}

#[test]
fn a_corrupt_entry_falls_back_to_the_source_and_is_replaced() {
    let fixture = Fixture::new("corrupt");
    let script = fixture.script("app.cjs", "cold");

    assert_eq!(code(&onde(&fixture.cache, &script, None)), 0);
    let entry = fixture.entries().pop().expect("entry written");
    std::fs::write(&entry, b"ONDEBC01 truncated").expect("truncate");

    let output = onde(&fixture.cache, &script, None);
    assert_eq!(code(&output), 0);
    assert_eq!(stdout(&output), "cold:2\n", "the source path still runs");

    let repaired = std::fs::read(&entry).expect("entry exists");
    assert_eq!(&repaired[..8], b"ONDEBC01");
    assert!(
        repaired.len() > b"ONDEBC01 truncated".len() + 64,
        "the bad entry is replaced"
    );
}

#[test]
fn identical_files_keep_their_own_names() {
    let fixture = Fixture::new("names");
    let first = fixture.script("first.cjs", "same");
    let second_dir = fixture.dir.join("second.cjs");
    std::fs::copy(&first, &second_dir).expect("copy");

    let a = onde(&fixture.cache, &first, Some("name"));
    let b = onde(&fixture.cache, &second_dir, Some("name"));
    assert_eq!(code(&a), 0);
    assert_eq!(code(&b), 0);
    assert!(
        stdout(&a).trim_end().ends_with("first.cjs"),
        "{}",
        stdout(&a)
    );
    assert!(
        stdout(&b).trim_end().ends_with("second.cjs"),
        "{}",
        stdout(&b)
    );
    assert_eq!(
        fixture.entries().len(),
        2,
        "identical content at two paths is two entries"
    );
}

#[test]
fn stack_frames_survive_a_hit() {
    let fixture = Fixture::new("stacks");
    let script = fixture.script("app.cjs", "cold");

    assert_eq!(code(&onde(&fixture.cache, &script, None)), 0);
    let output = onde(&fixture.cache, &script, Some("throw"));
    assert_eq!(code(&output), 1);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("boom") && stderr.contains("app.cjs:2"),
        "the cached bytecode keeps the file and line: {stderr}"
    );
}

#[test]
fn a_script_below_the_threshold_is_not_cached() {
    let fixture = Fixture::new("small");
    let script = fixture.dir.join("small.cjs");
    std::fs::write(&script, "console.log('small');\n").expect("write");

    let output = onde(&fixture.cache, &script, None);
    assert_eq!(code(&output), 0);
    assert_eq!(stdout(&output), "small\n");
    assert!(
        fixture.entries().is_empty(),
        "a tiny file is not worth an entry"
    );
}
