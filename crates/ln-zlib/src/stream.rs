//! Incremental gzip / zlib / raw-deflate codecs (`Inflater` and `Deflater`).
//!
//! `flate2` is built with `rust_backend` (`miniz_oxide`), which has no built-in gzip framing on
//! `Compress`/`Decompress`. `Format::Gzip` therefore layers a small RFC 1952 header/trailer state
//! machine over raw DEFLATE so a header or trailer split across arbitrary chunk boundaries — and
//! concatenated gzip members — behave identically to a single whole-buffer call.

use flate2::{Compress, Compression, Crc, Decompress, FlushCompress, FlushDecompress, Status};
use ln_error::NodeError;

use crate::{buf_error, data_error, too_large, Format};

/// Fixed 10-byte RFC 1952 gzip header: ID1, ID2, CM=DEFLATE, FLG=0, MTIME=0, XFL=0, OS=unknown.
const GZIP_HEADER: [u8; 10] = [0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff];

/// Per-iteration scratch buffer size for incremental inflate/deflate loops.
const CHUNK_SIZE: usize = 16 * 1024;

// --- Gzip header flag bits (RFC 1952 §2.3.1) -------------------------------------------------

const FHCRC: u8 = 0x02;
const FEXTRA: u8 = 0x04;
const FNAME: u8 = 0x08;
const FCOMMENT: u8 = 0x10;
const FRESERVED: u8 = 0xe0;

#[derive(Debug)]
enum GzipPhase {
    /// Collecting the fixed 10-byte header. `len == 0` before any byte of this member arrived.
    HeaderFixed { buf: [u8; 10], len: usize },
    /// Collecting the 2-byte little-endian `XLEN` for `FEXTRA`.
    ExtraLen { flg: u8, buf: [u8; 2], len: usize },
    /// Skipping `remaining` bytes of `FEXTRA` payload.
    ExtraBody { flg: u8, remaining: usize },
    /// Skipping NUL-terminated `FNAME`.
    Name { flg: u8 },
    /// Skipping NUL-terminated `FCOMMENT`.
    Comment { flg: u8 },
    /// Collecting the 2-byte little-endian `CRC16` for `FHCRC`.
    HeaderCrc { buf: [u8; 2], len: usize },
    /// Inflating the raw DEFLATE member payload.
    Body,
    /// Collecting the 8-byte trailer (`CRC32` + `ISIZE`).
    Trailer { buf: [u8; 8], len: usize },
    /// One complete member has been verified; additional bytes begin another member.
    MemberDone,
}

impl GzipPhase {
    fn after_fixed(flg: u8) -> Self {
        if flg & FEXTRA != 0 {
            GzipPhase::ExtraLen {
                flg,
                buf: [0; 2],
                len: 0,
            }
        } else {
            Self::after_extra(flg)
        }
    }

    fn after_extra(flg: u8) -> Self {
        if flg & FNAME != 0 {
            GzipPhase::Name { flg }
        } else {
            Self::after_name(flg)
        }
    }

    fn after_name(flg: u8) -> Self {
        if flg & FCOMMENT != 0 {
            GzipPhase::Comment { flg }
        } else {
            Self::after_comment(flg)
        }
    }

    fn after_comment(flg: u8) -> Self {
        if flg & FHCRC != 0 {
            GzipPhase::HeaderCrc {
                buf: [0; 2],
                len: 0,
            }
        } else {
            GzipPhase::Body
        }
    }
}

/// Incremental decompressor supporting `gzip`, `zlib`, and raw DEFLATE.
pub struct Inflater {
    format: Format,
    state: Decompress,
    max_output: usize,
    gzip: GzipPhase,
    header_crc: Crc,
    body_crc: Crc,
    done: bool,
    finished: bool,
}

impl Inflater {
    /// Create a new streaming decompressor. `max_output == 0` disables the per-call output cap.
    pub fn new(format: Format, max_output: usize) -> Self {
        Self {
            format,
            state: Decompress::new(format == Format::Zlib),
            max_output,
            gzip: GzipPhase::HeaderFixed {
                buf: [0; 10],
                len: 0,
            },
            header_crc: Crc::new(),
            body_crc: Crc::new(),
            done: false,
            finished: false,
        }
    }

    /// Feed a chunk of compressed input bytes and return all decompressed bytes produced so far.
    pub fn update(&mut self, input: &[u8]) -> Result<Vec<u8>, NodeError> {
        if self.finished {
            return Err(buf_error("zlib stream already finished"));
        }
        if input.is_empty() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        match self.format {
            Format::Gzip => self.update_gzip(input, &mut out)?,
            Format::Zlib | Format::Raw => self.update_plain(input, &mut out)?,
        }
        Ok(out)
    }

    /// Flush any remaining buffered state and verify end-of-stream / trailer invariants.
    pub fn finish(&mut self) -> Result<Vec<u8>, NodeError> {
        if self.finished {
            return Ok(Vec::new());
        }
        self.finished = true;
        match self.format {
            Format::Gzip => match self.gzip {
                GzipPhase::MemberDone => Ok(Vec::new()),
                _ => Err(buf_error("unexpected end of file")),
            },
            Format::Zlib | Format::Raw => {
                let mut out = Vec::new();
                if !self.done {
                    self.drain_plain(&[], FlushDecompress::Finish, &mut out)?;
                }
                if !self.done {
                    return Err(buf_error("unexpected end of file"));
                }
                Ok(out)
            }
        }
    }

    fn push_output(&self, out: &mut Vec<u8>, chunk: &[u8]) -> Result<(), NodeError> {
        if self.max_output != 0 && out.len().saturating_add(chunk.len()) > self.max_output {
            return Err(too_large(self.max_output));
        }
        out.extend_from_slice(chunk);
        Ok(())
    }

    fn update_plain(&mut self, input: &[u8], out: &mut Vec<u8>) -> Result<(), NodeError> {
        if self.done {
            return Ok(());
        }
        self.drain_plain(input, FlushDecompress::None, out)
    }

    fn drain_plain(
        &mut self,
        input: &[u8],
        flush: FlushDecompress,
        out: &mut Vec<u8>,
    ) -> Result<(), NodeError> {
        let mut pos = 0usize;
        let mut scratch = [0u8; CHUNK_SIZE];
        loop {
            let before_in = self.state.total_in();
            let before_out = self.state.total_out();
            let status = self
                .state
                .decompress(&input[pos..], &mut scratch, flush)
                .map_err(|error| data_error(format!("invalid compressed data: {error}")))?;
            let consumed = (self.state.total_in() - before_in) as usize;
            let produced = (self.state.total_out() - before_out) as usize;
            pos += consumed;
            if produced > 0 {
                self.push_output(out, &scratch[..produced])?;
            }
            match status {
                Status::StreamEnd => {
                    self.done = true;
                    break;
                }
                Status::Ok => {
                    if pos >= input.len() && produced == 0 {
                        break;
                    }
                }
                Status::BufError => {
                    if consumed == 0 && produced == 0 {
                        break;
                    }
                }
            }
        }
        Ok(())
    }

    fn update_gzip(&mut self, input: &[u8], out: &mut Vec<u8>) -> Result<(), NodeError> {
        let mut pos = 0usize;
        let mut scratch = [0u8; CHUNK_SIZE];

        while pos < input.len() {
            match &mut self.gzip {
                GzipPhase::MemberDone => {
                    self.header_crc = Crc::new();
                    self.gzip = GzipPhase::HeaderFixed {
                        buf: [0; 10],
                        len: 0,
                    };
                }
                GzipPhase::HeaderFixed { buf, len } => {
                    let take = (10 - *len).min(input.len() - pos);
                    buf[*len..*len + take].copy_from_slice(&input[pos..pos + take]);
                    self.header_crc.update(&input[pos..pos + take]);
                    *len += take;
                    pos += take;
                    if *len == 10 {
                        if buf[0] != 0x1f || buf[1] != 0x8b {
                            return Err(data_error("incorrect header check"));
                        }
                        if buf[2] != 0x08 {
                            return Err(data_error("unknown compression method"));
                        }
                        let flg = buf[3];
                        if flg & FRESERVED != 0 {
                            return Err(data_error("unknown header flags set"));
                        }
                        let next = GzipPhase::after_fixed(flg);
                        if matches!(next, GzipPhase::Body) {
                            self.state = Decompress::new(false);
                            self.body_crc = Crc::new();
                        }
                        self.gzip = next;
                    }
                }
                GzipPhase::ExtraLen { flg, buf, len } => {
                    let flg = *flg;
                    let take = (2 - *len).min(input.len() - pos);
                    buf[*len..*len + take].copy_from_slice(&input[pos..pos + take]);
                    self.header_crc.update(&input[pos..pos + take]);
                    *len += take;
                    pos += take;
                    if *len == 2 {
                        let xlen = u16::from_le_bytes(*buf) as usize;
                        if xlen == 0 {
                            let next = GzipPhase::after_extra(flg);
                            if matches!(next, GzipPhase::Body) {
                                self.state = Decompress::new(false);
                                self.body_crc = Crc::new();
                            }
                            self.gzip = next;
                        } else {
                            self.gzip = GzipPhase::ExtraBody {
                                flg,
                                remaining: xlen,
                            };
                        }
                    }
                }
                GzipPhase::ExtraBody { flg, remaining } => {
                    let flg = *flg;
                    let take = (*remaining).min(input.len() - pos);
                    self.header_crc.update(&input[pos..pos + take]);
                    *remaining -= take;
                    pos += take;
                    if *remaining == 0 {
                        let next = GzipPhase::after_extra(flg);
                        if matches!(next, GzipPhase::Body) {
                            self.state = Decompress::new(false);
                            self.body_crc = Crc::new();
                        }
                        self.gzip = next;
                    }
                }
                GzipPhase::Name { flg } => {
                    let flg = *flg;
                    if let Some(rel) = input[pos..].iter().position(|&b| b == 0) {
                        self.header_crc.update(&input[pos..=pos + rel]);
                        pos += rel + 1;
                        let next = GzipPhase::after_name(flg);
                        if matches!(next, GzipPhase::Body) {
                            self.state = Decompress::new(false);
                            self.body_crc = Crc::new();
                        }
                        self.gzip = next;
                    } else {
                        self.header_crc.update(&input[pos..]);
                        pos = input.len();
                    }
                }
                GzipPhase::Comment { flg } => {
                    let flg = *flg;
                    if let Some(rel) = input[pos..].iter().position(|&b| b == 0) {
                        self.header_crc.update(&input[pos..=pos + rel]);
                        pos += rel + 1;
                        let next = GzipPhase::after_comment(flg);
                        if matches!(next, GzipPhase::Body) {
                            self.state = Decompress::new(false);
                            self.body_crc = Crc::new();
                        }
                        self.gzip = next;
                    } else {
                        self.header_crc.update(&input[pos..]);
                        pos = input.len();
                    }
                }
                GzipPhase::HeaderCrc { buf, len } => {
                    let take = (2 - *len).min(input.len() - pos);
                    buf[*len..*len + take].copy_from_slice(&input[pos..pos + take]);
                    *len += take;
                    pos += take;
                    if *len == 2 {
                        let expected = u16::from_le_bytes(*buf);
                        let actual = (self.header_crc.sum() & 0xffff) as u16;
                        if expected != actual {
                            return Err(data_error("header crc mismatch"));
                        }
                        self.state = Decompress::new(false);
                        self.body_crc = Crc::new();
                        self.gzip = GzipPhase::Body;
                    }
                }
                GzipPhase::Body => {
                    let before_in = self.state.total_in();
                    let before_out = self.state.total_out();
                    let status = self
                        .state
                        .decompress(&input[pos..], &mut scratch, FlushDecompress::None)
                        .map_err(|error| data_error(format!("invalid compressed data: {error}")))?;
                    let consumed = (self.state.total_in() - before_in) as usize;
                    let produced = (self.state.total_out() - before_out) as usize;
                    pos += consumed;
                    if produced > 0 {
                        self.body_crc.update(&scratch[..produced]);
                        self.push_output(out, &scratch[..produced])?;
                    }
                    match status {
                        Status::StreamEnd => {
                            self.gzip = GzipPhase::Trailer {
                                buf: [0; 8],
                                len: 0,
                            };
                        }
                        Status::Ok => {
                            if pos >= input.len() && produced == 0 {
                                break;
                            }
                        }
                        Status::BufError => {
                            if consumed == 0 && produced == 0 {
                                break;
                            }
                        }
                    }
                }
                GzipPhase::Trailer { buf, len } => {
                    let take = (8 - *len).min(input.len() - pos);
                    buf[*len..*len + take].copy_from_slice(&input[pos..pos + take]);
                    *len += take;
                    pos += take;
                    if *len == 8 {
                        let expected_crc = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
                        let expected_isize = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]);
                        if expected_crc != self.body_crc.sum() {
                            return Err(data_error("incorrect data check"));
                        }
                        if expected_isize != self.body_crc.amount() {
                            return Err(data_error("incorrect length check"));
                        }
                        self.gzip = GzipPhase::MemberDone;
                    }
                }
            }
        }
        Ok(())
    }
}

/// Incremental compressor supporting `gzip`, `zlib`, and raw DEFLATE.
pub struct Deflater {
    format: Format,
    state: Compress,
    max_output: usize,
    header_written: bool,
    crc: Crc,
    finished: bool,
}

impl Deflater {
    /// Create a new streaming compressor. `level < 0` uses the default compression level.
    /// `max_output == 0` disables the per-call output cap.
    pub fn new(format: Format, level: i32, max_output: usize) -> Self {
        let compression = if level < 0 {
            Compression::default()
        } else {
            Compression::new(level.min(9) as u32)
        };
        Self {
            format,
            state: Compress::new(compression, format == Format::Zlib),
            max_output,
            header_written: false,
            crc: Crc::new(),
            finished: false,
        }
    }

    fn push_output(&self, out: &mut Vec<u8>, chunk: &[u8]) -> Result<(), NodeError> {
        if self.max_output != 0 && out.len().saturating_add(chunk.len()) > self.max_output {
            return Err(too_large(self.max_output));
        }
        out.extend_from_slice(chunk);
        Ok(())
    }

    fn ensure_header(&mut self, out: &mut Vec<u8>) -> Result<(), NodeError> {
        if self.format == Format::Gzip && !self.header_written {
            self.header_written = true;
            self.push_output(out, &GZIP_HEADER)?;
        }
        Ok(())
    }

    /// Feed a chunk of uncompressed bytes and return all compressed bytes produced so far.
    pub fn update(&mut self, input: &[u8]) -> Result<Vec<u8>, NodeError> {
        if self.finished {
            return Err(buf_error("zlib stream already finished"));
        }
        if input.is_empty() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        self.ensure_header(&mut out)?;
        if self.format == Format::Gzip {
            self.crc.update(input);
        }

        let mut pos = 0usize;
        let mut scratch = [0u8; CHUNK_SIZE];
        loop {
            let before_in = self.state.total_in();
            let before_out = self.state.total_out();
            let status = self
                .state
                .compress(&input[pos..], &mut scratch, FlushCompress::None)
                .map_err(|error| data_error(format!("compression failed: {error}")))?;
            let consumed = (self.state.total_in() - before_in) as usize;
            let produced = (self.state.total_out() - before_out) as usize;
            pos += consumed;
            if produced > 0 {
                self.push_output(&mut out, &scratch[..produced])?;
            }
            match status {
                Status::StreamEnd => break,
                Status::Ok => {
                    if pos >= input.len() && produced == 0 {
                        break;
                    }
                }
                Status::BufError => {
                    if consumed == 0 && produced == 0 {
                        break;
                    }
                }
            }
        }
        Ok(out)
    }

    /// Flush remaining compressed data and append any format trailer (gzip CRC32/ISIZE or zlib adler32).
    pub fn finish(&mut self) -> Result<Vec<u8>, NodeError> {
        if self.finished {
            return Ok(Vec::new());
        }
        self.finished = true;
        let mut out = Vec::new();
        self.ensure_header(&mut out)?;

        let mut scratch = [0u8; CHUNK_SIZE];
        loop {
            let before_out = self.state.total_out();
            let status = self
                .state
                .compress(&[], &mut scratch, FlushCompress::Finish)
                .map_err(|error| data_error(format!("compression failed: {error}")))?;
            let produced = (self.state.total_out() - before_out) as usize;
            if produced > 0 {
                self.push_output(&mut out, &scratch[..produced])?;
            }
            match status {
                Status::StreamEnd => break,
                Status::Ok => continue,
                Status::BufError => {
                    if produced == 0 {
                        break;
                    }
                }
            }
        }

        if self.format == Format::Gzip {
            let mut trailer = [0u8; 8];
            trailer[0..4].copy_from_slice(&self.crc.sum().to_le_bytes());
            trailer[4..8].copy_from_slice(&self.crc.amount().to_le_bytes());
            self.push_output(&mut out, &trailer)?;
        }

        Ok(out)
    }
}
