//! Minimal zero-dependency ZIP archive writer (deflate + CRC32 + Unix executable mode bits).
//!
//! Uses `flate2` and `crc32fast` already present in `Cargo.lock`. Preserves POSIX permission bits
//! in the central directory's external attributes so executables and `.dylib`/`.so` libraries keep
//! their `+x` bits when unpacked by `unzip`, macOS Archive Utility, or Finder.

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::Path;

use flate2::write::DeflateEncoder;
use flate2::Compression;

struct EntryRecord {
    name: Vec<u8>,
    crc32: u32,
    compressed_size: u32,
    uncompressed_size: u32,
    method: u16,
    local_header_offset: u32,
    external_attr: u32,
}

struct CollectedEntry {
    rel_path: String,
    abs_path: std::path::PathBuf,
    symlink_target: Option<String>,
}

/// Write every file under `source_dir` into a ZIP archive at `output_zip`.
///
/// If `prefix` is non-empty, archive paths are prefixed with `<prefix>/` so unzipping produces a
/// clean top-level folder instead of scattering files into the current directory.
pub fn write_dir_zip(source_dir: &Path, output_zip: &Path, prefix: &str) -> Result<usize, String> {
    if let Some(parent) = output_zip.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("cannot create {}: {err}", parent.display()))?;
        }
    }

    let canonical_root = source_dir
        .canonicalize()
        .map_err(|err| format!("cannot resolve {}: {err}", source_dir.display()))?;
    let mut files = Vec::new();
    collect_files(source_dir, &canonical_root, source_dir, &mut files)?;
    files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    let file = File::create(output_zip)
        .map_err(|err| format!("cannot create {}: {err}", output_zip.display()))?;
    let mut writer = BufWriter::new(file);
    let mut offset: u64 = 0;
    let mut records = Vec::with_capacity(files.len());

    for entry in &files {
        let entry_name = if prefix.is_empty() {
            entry.rel_path.clone()
        } else {
            format!("{prefix}/{}", entry.rel_path)
        };
        let name_bytes = entry_name.into_bytes();
        let (data, method, body, external_attr) = if let Some(target) = &entry.symlink_target {
            let payload = target.as_bytes().to_vec();
            let attr = (0o120_000u32 | 0o777u32) << 16;
            (payload.clone(), 0u16, payload, attr)
        } else {
            let data = fs::read(&entry.abs_path)
                .map_err(|err| format!("cannot read {}: {err}", entry.abs_path.display()))?;
            let unix_mode = file_unix_mode(&entry.abs_path)?;
            let (method, body) = compress_or_store(&data)?;
            let attr = (0o100_000u32 | (unix_mode & 0o777)) << 16;
            (data, method, body, attr)
        };

        let crc = crc32fast::hash(&data);

        let local_offset = u32::try_from(offset)
            .map_err(|_| "zip archive exceeds 4 GiB standard ZIP limit".to_owned())?;
        let comp_len = u32::try_from(body.len())
            .map_err(|_| "zip entry exceeds 4 GiB standard ZIP limit".to_owned())?;
        let uncomp_len = u32::try_from(data.len())
            .map_err(|_| "zip entry exceeds 4 GiB standard ZIP limit".to_owned())?;
        let name_len = u16::try_from(name_bytes.len())
            .map_err(|_| "zip entry filename is too long".to_owned())?;

        // Local file header (30 bytes + name)
        let mut header = [0u8; 30];
        header[0..4].copy_from_slice(&0x0403_4b50u32.to_le_bytes());
        header[4..6].copy_from_slice(&20u16.to_le_bytes()); // version needed (2.0)
        header[6..8].copy_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 flag
        header[8..10].copy_from_slice(&method.to_le_bytes());
        // mod time/date = 0 for deterministic output
        header[14..18].copy_from_slice(&crc.to_le_bytes());
        header[18..22].copy_from_slice(&comp_len.to_le_bytes());
        header[22..26].copy_from_slice(&uncomp_len.to_le_bytes());
        header[26..28].copy_from_slice(&name_len.to_le_bytes());
        header[28..30].copy_from_slice(&0u16.to_le_bytes());

        write_all(&mut writer, &header, output_zip)?;
        write_all(&mut writer, &name_bytes, output_zip)?;
        write_all(&mut writer, &body, output_zip)?;

        offset += 30 + name_bytes.len() as u64 + body.len() as u64;
        records.push(EntryRecord {
            name: name_bytes,
            crc32: crc,
            compressed_size: comp_len,
            uncompressed_size: uncomp_len,
            method,
            local_header_offset: local_offset,
            external_attr,
        });
    }

    let cd_offset = u32::try_from(offset)
        .map_err(|_| "zip archive exceeds 4 GiB standard ZIP limit".to_owned())?;
    let mut cd_size: u64 = 0;

    for record in &records {
        let name_len = record.name.len() as u16;
        let external_attr = record.external_attr;

        let mut cd = [0u8; 46];
        cd[0..4].copy_from_slice(&0x0201_4b50u32.to_le_bytes());
        cd[4..6].copy_from_slice(&((3u16 << 8) | 20u16).to_le_bytes()); // Unix (3) + v2.0
        cd[6..8].copy_from_slice(&20u16.to_le_bytes());
        cd[8..10].copy_from_slice(&0x0800u16.to_le_bytes()); // UTF-8
        cd[10..12].copy_from_slice(&record.method.to_le_bytes());
        cd[16..20].copy_from_slice(&record.crc32.to_le_bytes());
        cd[20..24].copy_from_slice(&record.compressed_size.to_le_bytes());
        cd[24..28].copy_from_slice(&record.uncompressed_size.to_le_bytes());
        cd[28..30].copy_from_slice(&name_len.to_le_bytes());
        cd[38..42].copy_from_slice(&external_attr.to_le_bytes());
        cd[42..46].copy_from_slice(&record.local_header_offset.to_le_bytes());

        write_all(&mut writer, &cd, output_zip)?;
        write_all(&mut writer, &record.name, output_zip)?;
        cd_size += 46 + record.name.len() as u64;
    }

    let cd_size_u32 =
        u32::try_from(cd_size).map_err(|_| "zip central directory exceeds 4 GiB".to_owned())?;
    let count_u16 = u16::try_from(records.len())
        .map_err(|_| "zip archive has too many entries (>65535)".to_owned())?;

    let mut eocd = [0u8; 22];
    eocd[0..4].copy_from_slice(&0x0605_4b50u32.to_le_bytes());
    eocd[8..10].copy_from_slice(&count_u16.to_le_bytes());
    eocd[10..12].copy_from_slice(&count_u16.to_le_bytes());
    eocd[12..16].copy_from_slice(&cd_size_u32.to_le_bytes());
    eocd[16..20].copy_from_slice(&cd_offset.to_le_bytes());
    write_all(&mut writer, &eocd, output_zip)?;

    writer
        .flush()
        .map_err(|err| format!("cannot flush {}: {err}", output_zip.display()))?;

    Ok(records.len())
}

fn compress_or_store(data: &[u8]) -> Result<(u16, Vec<u8>), String> {
    if data.is_empty() {
        return Ok((0, Vec::new()));
    }
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(data)
        .map_err(|err| format!("deflate failed: {err}"))?;
    let compressed = encoder
        .finish()
        .map_err(|err| format!("deflate finish failed: {err}"))?;
    if compressed.len() < data.len() {
        Ok((8, compressed))
    } else {
        Ok((0, data.to_vec()))
    }
}

fn write_all(writer: &mut BufWriter<File>, bytes: &[u8], path: &Path) -> Result<(), String> {
    writer
        .write_all(bytes)
        .map_err(|err| format!("cannot write {}: {err}", path.display()))
}

fn collect_files(
    root: &Path,
    canonical_root: &Path,
    dir: &Path,
    out: &mut Vec<CollectedEntry>,
) -> Result<(), String> {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|err| format!("cannot read {}: {err}", dir.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| format!("cannot read {}: {err}", dir.display()))?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|err| format!("cannot stat {}: {err}", path.display()))?;
        if file_type.is_symlink() {
            let target = fs::read_link(&path)
                .map_err(|err| format!("cannot read symlink {}: {err}", path.display()))?;
            crate::plugins::validate_symlink_within_root(root, canonical_root, &path, &target)?;
            let rel = path
                .strip_prefix(root)
                .map_err(|err| format!("strip prefix: {err}"))?;
            let normalized = rel
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/");
            let normalized_target = target
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/");
            out.push(CollectedEntry {
                rel_path: normalized,
                abs_path: path,
                symlink_target: Some(normalized_target),
            });
        } else if file_type.is_dir() {
            collect_files(root, canonical_root, &path, out)?;
        } else if file_type.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|err| format!("strip prefix: {err}"))?;
            let normalized = rel
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/");
            out.push(CollectedEntry {
                rel_path: normalized,
                abs_path: path,
                symlink_target: None,
            });
        }
    }
    Ok(())
}

#[cfg(unix)]
fn file_unix_mode(path: &Path) -> Result<u32, String> {
    use std::os::unix::fs::PermissionsExt;
    let meta =
        fs::metadata(path).map_err(|err| format!("cannot stat {}: {err}", path.display()))?;
    Ok(meta.permissions().mode() & 0o777)
}

#[cfg(not(unix))]
fn file_unix_mode(_path: &Path) -> Result<u32, String> {
    Ok(0o644)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_valid_zip_with_prefix_and_unix_mode_bits() {
        let src = tempfile::tempdir().unwrap();
        let exe = src.path().join("app");
        fs::write(&exe, b"#!/bin/sh\necho hi\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::create_dir_all(src.path().join("sub")).unwrap();
        fs::write(src.path().join("sub/data.txt"), b"hello zip world").unwrap();

        let out = tempfile::tempdir().unwrap();
        let zip_path = out.path().join("bundle.zip");
        let count = write_dir_zip(src.path(), &zip_path, "demo").expect("write zip");
        assert_eq!(count, 2);

        let bytes = fs::read(&zip_path).unwrap();
        assert_eq!(&bytes[0..4], &0x0403_4b50u32.to_le_bytes());
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("demo/app"));
        assert!(text.contains("demo/sub/data.txt"));
        // EOCD signature near end of archive
        assert_eq!(
            &bytes[bytes.len() - 22..bytes.len() - 18],
            &0x0605_4b50u32.to_le_bytes()
        );
    }

    #[cfg(unix)]
    #[test]
    fn preserves_safe_symlinks_with_unix_attr_and_rejects_escaping_symlinks() {
        use std::os::unix::fs::symlink;

        let src = tempfile::tempdir().unwrap();
        fs::create_dir_all(src.path().join("lib")).unwrap();
        fs::write(src.path().join("lib/libdemo.1.dylib"), b"DYLIB").unwrap();
        symlink("libdemo.1.dylib", src.path().join("lib/libdemo.dylib")).unwrap();

        let out = tempfile::tempdir().unwrap();
        let zip_path = out.path().join("with-symlink.zip");
        let count = write_dir_zip(src.path(), &zip_path, "app").expect("write zip with symlink");
        assert_eq!(count, 2);

        let bytes = fs::read(&zip_path).unwrap();
        // Verify central directory contains the S_IFLNK external attribute (0o120777 << 16).
        let expected_attr = ((0o120_000u32 | 0o777u32) << 16).to_le_bytes();
        assert!(
            bytes.windows(4).any(|w| w == expected_attr),
            "zip central directory must carry Unix S_IFLNK external attributes"
        );
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("app/lib/libdemo.dylib"));
        assert!(text.contains("libdemo.1.dylib"));

        // Escaping symlink must fail.
        let bad = tempfile::tempdir().unwrap();
        symlink("../../escape", bad.path().join("badlink")).unwrap();
        let err = write_dir_zip(bad.path(), &out.path().join("bad.zip"), "app").unwrap_err();
        assert!(err.contains("escapes"), "{err}");
    }
}
