//! Streaming `Inflater` / `Deflater` tests: split-boundary headers/trailers, concatenated gzip
//! members, truncation, corruption, max-output enforcement, and repeated lifecycle churn.

use flate2::Crc;
use ln_zlib::{compress, decompress, Deflater, Format, Inflater};

fn deflate_chunks(format: Format, chunks: &[&[u8]], level: i32) -> Vec<u8> {
    let mut deflater = Deflater::new(format, level, 0);
    let mut out = Vec::new();
    for chunk in chunks {
        out.extend_from_slice(&deflater.update(chunk).expect("deflate update"));
    }
    out.extend_from_slice(&deflater.finish().expect("deflate finish"));
    out
}

fn inflate_chunks(
    format: Format,
    chunks: &[&[u8]],
    max_output: usize,
) -> Result<Vec<u8>, ln_error::NodeError> {
    let mut inflater = Inflater::new(format, max_output);
    let mut out = Vec::new();
    for chunk in chunks {
        out.extend_from_slice(&inflater.update(chunk)?);
    }
    out.extend_from_slice(&inflater.finish()?);
    Ok(out)
}

#[test]
fn all_formats_round_trip_in_chunks_and_interop_with_oneshot() {
    let payload: Vec<u8> = (0..50_000).map(|i| (i % 251) as u8).collect();
    for format in [Format::Gzip, Format::Zlib, Format::Raw] {
        let chunks: Vec<&[u8]> = payload.chunks(137).collect();
        let compressed = deflate_chunks(format, &chunks, 6);
        assert_eq!(
            decompress(format, &compressed, 0).expect("oneshot decompress"),
            payload
        );

        let wire_chunks: Vec<&[u8]> = compressed.chunks(19).collect();
        let decoded = inflate_chunks(format, &wire_chunks, 0).expect("stream inflate");
        assert_eq!(decoded, payload);

        // Also inflate bytes compressed by the one-shot encoder byte-by-byte.
        let oneshot = compress(format, b"hello streaming zlib!", 6).expect("oneshot compress");
        let single_bytes: Vec<&[u8]> = oneshot.chunks(1).collect();
        assert_eq!(
            inflate_chunks(format, &single_bytes, 0).expect("byte-by-byte inflate"),
            b"hello streaming zlib!"
        );
    }
}

#[test]
fn empty_payload_round_trips_for_all_formats() {
    for format in [Format::Gzip, Format::Zlib, Format::Raw] {
        let compressed = deflate_chunks(format, &[], -1);
        let decoded = inflate_chunks(format, &[&compressed], 0).expect("empty inflate");
        assert!(decoded.is_empty());
    }
}

#[test]
fn gzip_optional_header_fields_split_at_every_byte() {
    // Build a valid RFC 1952 gzip member carrying FEXTRA, FNAME, FCOMMENT, and FHCRC.
    let body = b"optional header fields payload";
    let raw_deflate = compress(Format::Raw, body, 6).expect("raw deflate");

    let mut header = vec![
        0x1f,
        0x8b,
        0x08,
        0x02 | 0x04 | 0x08 | 0x10, // FHCRC | FEXTRA | FNAME | FCOMMENT
        0,
        0,
        0,
        0,
        0,
        0xff,
    ];
    // FEXTRA: 3 bytes
    header.extend_from_slice(&3u16.to_le_bytes());
    header.extend_from_slice(b"XYZ");
    // FNAME: NUL-terminated
    header.extend_from_slice(b"sample.txt\0");
    // FCOMMENT: NUL-terminated
    header.extend_from_slice(b"split header test\0");
    // FHCRC: low 16 bits of CRC32 over header bytes so far
    let mut hcrc = Crc::new();
    hcrc.update(&header);
    header.extend_from_slice(&((hcrc.sum() & 0xffff) as u16).to_le_bytes());

    let mut member = header;
    member.extend_from_slice(&raw_deflate);
    let mut bcrc = Crc::new();
    bcrc.update(body);
    member.extend_from_slice(&bcrc.sum().to_le_bytes());
    member.extend_from_slice(&(body.len() as u32).to_le_bytes());

    // Feed 1 byte at a time so every header field and trailer byte crosses a push boundary.
    let single_bytes: Vec<&[u8]> = member.chunks(1).collect();
    let decoded = inflate_chunks(Format::Gzip, &single_bytes, 0).expect("split gzip");
    assert_eq!(decoded, body);

    // Corrupting the header CRC must fail with Z_DATA_ERROR.
    let mut bad_hcrc = member.clone();
    // FHCRC sits right before `raw_deflate`.
    let hcrc_offset = member.len() - raw_deflate.len() - 8 - 1;
    bad_hcrc[hcrc_offset] ^= 0xff;
    let err = inflate_chunks(Format::Gzip, &[&bad_hcrc], 0).expect_err("bad hcrc");
    assert_eq!(err.code, "Z_DATA_ERROR");
}

#[test]
fn concatenated_gzip_members_across_split_boundaries() {
    let a = compress(Format::Gzip, b"first member ", 6).expect("gzip a");
    let b = compress(Format::Gzip, b"second member ", 6).expect("gzip b");
    let c = compress(Format::Gzip, b"third member", 6).expect("gzip c");

    let mut combined = Vec::new();
    combined.extend_from_slice(&a);
    combined.extend_from_slice(&b);
    combined.extend_from_slice(&c);

    // Feed in 3-byte chunks so member boundaries fall mid-chunk.
    let chunks: Vec<&[u8]> = combined.chunks(3).collect();
    let decoded = inflate_chunks(Format::Gzip, &chunks, 0).expect("concatenated gzip");
    assert_eq!(decoded, b"first member second member third member");
}

#[test]
fn truncated_and_empty_streams_error_with_z_buf_error() {
    for format in [Format::Gzip, Format::Zlib, Format::Raw] {
        let err = inflate_chunks(format, &[], 0).expect_err("empty input must fail");
        assert_eq!(err.code, "Z_BUF_ERROR", "format={format:?}");

        let packed = compress(format, b"truncated payload test data", 6).expect("compress");
        let truncated = &packed[..packed.len() - 2];
        let err = inflate_chunks(format, &[truncated], 0).expect_err("truncated must fail");
        assert!(
            err.code == "Z_BUF_ERROR" || err.code == "Z_DATA_ERROR",
            "format={format:?}, got {}",
            err.code
        );
    }
}

#[test]
fn corrupt_data_and_crc_errors_are_z_data_error() {
    let err = inflate_chunks(Format::Gzip, &[b"not gzip data at all"], 0).expect_err("bad magic");
    assert_eq!(err.code, "Z_DATA_ERROR");

    let mut packed = compress(Format::Gzip, b"checksum check", 6).expect("compress");
    let crc_idx = packed.len() - 6;
    packed[crc_idx] ^= 0x55;
    let err = inflate_chunks(Format::Gzip, &[&packed], 0).expect_err("bad crc");
    assert_eq!(err.code, "Z_DATA_ERROR");

    let mut bad_len = compress(Format::Gzip, b"length check", 6).expect("compress");
    let len_idx = bad_len.len() - 1;
    bad_len[len_idx] ^= 0x01;
    let err = inflate_chunks(Format::Gzip, &[&bad_len], 0).expect_err("bad isize");
    assert_eq!(err.code, "Z_DATA_ERROR");
}

#[test]
fn max_output_cap_is_enforced() {
    let packed = compress(Format::Gzip, &[b'a'; 8192], 6).expect("compress");
    let err = inflate_chunks(Format::Gzip, &[&packed], 1024).expect_err("over max_output");
    assert_eq!(err.code, "ERR_BUFFER_TOO_LARGE");
}

#[test]
fn ten_thousand_stream_lifecycles_succeed_cleanly() {
    for _ in 0..10_000 {
        let mut d = Deflater::new(Format::Gzip, 1, 64 * 1024);
        let mut packed = d.update(b"ping").expect("update");
        packed.extend_from_slice(&d.finish().expect("finish"));

        let mut inf = Inflater::new(Format::Gzip, 64 * 1024);
        let mut plain = inf.update(&packed).expect("inflate update");
        plain.extend_from_slice(&inf.finish().expect("inflate finish"));
        assert_eq!(plain, b"ping");
    }
}
