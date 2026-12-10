//! Zero-dependency UTF-8 line editor with in-memory history and non-TTY fallback (ADR-0016).
//!
//! Supported bindings in TTY raw mode:
//! - Left / Right arrows, Ctrl-B / Ctrl-F: move cursor
//! - Home / End, Ctrl-A / Ctrl-E: start / end of line
//! - Up / Down arrows, Ctrl-P / Ctrl-N: browse in-memory history (restoring unsent draft)
//! - Backspace / Delete: delete before / at cursor
//! - Ctrl-K / Ctrl-U / Ctrl-W: kill to end / to start / previous word
//! - Ctrl-L: clear screen and redraw current prompt
//! - Ctrl-C: interrupt line
//! - Ctrl-D: EOF on empty line, forward delete on non-empty line

use std::io::{self, BufRead, Read, Write};

#[cfg(unix)]
use crate::tty::RawModeGuard;

const DEFAULT_HISTORY_LIMIT: usize = 1000;

/// Outcome of one [`Editor::read_line`] call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadEvent {
    /// User submitted a line (without trailing newline).
    Line(String),
    /// User pressed Ctrl-C.
    Interrupt,
    /// User pressed Ctrl-D on an empty line or input reached EOF.
    Eof,
}

/// Editable UTF-8 line buffer with a character-indexed cursor.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LineBuffer {
    chars: Vec<char>,
    cursor: usize,
}

impl LineBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.chars.is_empty()
    }

    #[cfg(test)]
    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn tail_chars(&self) -> &[char] {
        &self.chars[self.cursor..]
    }

    pub fn chars(&self) -> &[char] {
        &self.chars
    }

    pub fn as_string(&self) -> String {
        self.chars.iter().collect()
    }

    pub fn set(&mut self, text: &str) {
        self.chars = text.chars().collect();
        self.cursor = self.chars.len();
    }

    pub fn insert(&mut self, ch: char) {
        self.chars.insert(self.cursor, ch);
        self.cursor += 1;
    }

    pub fn backspace(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        self.cursor -= 1;
        self.chars.remove(self.cursor);
        true
    }

    pub fn delete(&mut self) -> bool {
        if self.cursor >= self.chars.len() {
            return false;
        }
        self.chars.remove(self.cursor);
        true
    }

    pub fn move_left(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        self.cursor -= 1;
        true
    }

    pub fn move_right(&mut self) -> bool {
        if self.cursor >= self.chars.len() {
            return false;
        }
        self.cursor += 1;
        true
    }

    pub fn move_home(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        self.cursor = 0;
        true
    }

    pub fn move_end(&mut self) -> bool {
        if self.cursor == self.chars.len() {
            return false;
        }
        self.cursor = self.chars.len();
        true
    }

    /// Ctrl-K: delete from cursor to end of line.
    pub fn kill_to_end(&mut self) -> bool {
        if self.cursor >= self.chars.len() {
            return false;
        }
        self.chars.truncate(self.cursor);
        true
    }

    /// Ctrl-U: delete from start of line to cursor.
    pub fn kill_to_start(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        self.chars.drain(..self.cursor);
        self.cursor = 0;
        true
    }

    /// Ctrl-W: delete trailing whitespace and the preceding word before cursor.
    pub fn kill_prev_word(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        let mut start = self.cursor;
        while start > 0 && self.chars[start - 1].is_whitespace() {
            start -= 1;
        }
        while start > 0 && !self.chars[start - 1].is_whitespace() {
            start -= 1;
        }
        self.chars.drain(start..self.cursor);
        self.cursor = start;
        true
    }
}

#[derive(Debug, Clone)]
struct HistoryNav {
    index: usize,
    draft: String,
}

/// In-memory session command history with consecutive-duplicate suppression and draft restoration.
#[derive(Debug, Clone)]
pub struct History {
    entries: Vec<String>,
    limit: usize,
    nav: Option<HistoryNav>,
}

impl Default for History {
    fn default() -> Self {
        Self::new(DEFAULT_HISTORY_LIMIT)
    }
}

impl History {
    pub fn new(limit: usize) -> Self {
        Self {
            entries: Vec::new(),
            limit: limit.max(1),
            nav: None,
        }
    }

    pub fn push(&mut self, entry: String) {
        self.nav = None;
        let entry = entry.replace("\r\n", "\n").replace('\r', "\n");
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            return;
        }
        if self.entries.last().map(String::as_str) == Some(entry.as_str()) {
            return;
        }
        if self.entries.len() >= self.limit {
            self.entries.remove(0);
        }
        self.entries.push(entry);
    }

    pub fn reset_nav(&mut self) {
        self.nav = None;
    }

    /// Step backward (older) in history. Saves `current` as the draft on the first step.
    pub fn up(&mut self, current: &str) -> Option<&str> {
        if self.entries.is_empty() {
            return None;
        }
        match &mut self.nav {
            None => {
                let index = self.entries.len() - 1;
                self.nav = Some(HistoryNav {
                    index,
                    draft: current.to_owned(),
                });
                Some(&self.entries[index])
            }
            Some(nav) => {
                if nav.index == 0 {
                    return Some(&self.entries[0]);
                }
                nav.index -= 1;
                Some(&self.entries[nav.index])
            }
        }
    }

    /// Step forward (newer) in history, restoring the draft when passing the newest entry.
    pub fn down(&mut self) -> Option<String> {
        let nav = self.nav.as_mut()?;
        if nav.index + 1 < self.entries.len() {
            nav.index += 1;
            Some(self.entries[nav.index].clone())
        } else {
            let draft = self.nav.take().map(|n| n.draft).unwrap_or_default();
            Some(draft)
        }
    }
}

/// Interactive or piped line reader.
pub struct Editor {
    history: History,
    interactive_tty: bool,
}

impl Editor {
    pub fn new(interactive_tty: bool) -> Self {
        Self {
            history: History::default(),
            interactive_tty,
        }
    }

    pub fn push_history(&mut self, entry: String) {
        self.history.push(entry);
    }

    /// Read one line from stdin.
    ///
    /// In TTY mode, enters raw mode for the duration of this call only and restores cooked mode
    /// before returning. In non-TTY mode, reads cleanly via `BufRead::read_line` without printing a
    /// prompt.
    pub fn read_line(&mut self, prompt: &str) -> io::Result<ReadEvent> {
        if !self.interactive_tty {
            return read_piped_line(&mut io::stdin().lock());
        }

        #[cfg(unix)]
        {
            let _raw = RawModeGuard::enter()?;
            let stdin = io::stdin();
            let stdout = io::stdout();
            let mut reader = stdin.lock();
            let mut writer = stdout.lock();
            read_raw_line(&mut reader, &mut writer, prompt, &mut self.history)
        }

        #[cfg(not(unix))]
        {
            let stdin = io::stdin();
            let stdout = io::stdout();
            read_cooked_line(&mut stdin.lock(), &mut stdout.lock(), prompt)
        }
    }
}

/// Cooked line-buffered fallback used on non-Unix interactive terminals where `termios` raw mode
/// is unavailable.
#[allow(dead_code)]
fn read_cooked_line<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    prompt: &str,
) -> io::Result<ReadEvent> {
    write!(writer, "{prompt}")?;
    writer.flush()?;
    read_piped_line(reader)
}

fn read_piped_line<R: BufRead>(reader: &mut R) -> io::Result<ReadEvent> {
    let mut line = String::new();
    let n = reader.read_line(&mut line)?;
    if n == 0 {
        return Ok(ReadEvent::Eof);
    }
    if line.ends_with('\n') {
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
    }
    Ok(ReadEvent::Line(line))
}

#[derive(Debug, PartialEq, Eq)]
enum EscKey {
    Up,
    Down,
    Right,
    Left,
    Home,
    End,
    Delete,
    Unknown,
}

/// Core raw-mode read loop, parameterized over `Read`/`Write` for deterministic unit testing.
fn read_raw_line<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    prompt: &str,
    history: &mut History,
) -> io::Result<ReadEvent> {
    let mut buf = LineBuffer::new();
    history.reset_nav();
    render_line(writer, prompt, &buf)?;

    loop {
        let Some(byte) = read_byte(reader)? else {
            write!(writer, "\r\n")?;
            writer.flush()?;
            return Ok(ReadEvent::Eof);
        };

        match byte {
            b'\r' | b'\n' => {
                write!(writer, "\r\n")?;
                writer.flush()?;
                return Ok(ReadEvent::Line(buf.as_string()));
            }
            0x03 => {
                // Ctrl-C
                write!(writer, "\r\n")?;
                writer.flush()?;
                return Ok(ReadEvent::Interrupt);
            }
            0x04 => {
                // Ctrl-D: EOF on empty line, forward delete otherwise
                if buf.is_empty() {
                    write!(writer, "\r\n")?;
                    writer.flush()?;
                    return Ok(ReadEvent::Eof);
                }
                if buf.delete() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x01 => {
                // Ctrl-A
                if buf.move_home() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x05 => {
                // Ctrl-E
                if buf.move_end() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x02 => {
                // Ctrl-B
                if buf.move_left() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x06 => {
                // Ctrl-F
                if buf.move_right() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x08 | 0x7F => {
                // Backspace / DEL
                if buf.backspace() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x0B => {
                // Ctrl-K
                if buf.kill_to_end() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x15 => {
                // Ctrl-U
                if buf.kill_to_start() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x17 => {
                // Ctrl-W
                if buf.kill_prev_word() {
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x0C => {
                // Ctrl-L: clear screen and redraw
                write!(writer, "\x1b[2J\x1b[H")?;
                render_line(writer, prompt, &buf)?;
            }
            0x10 => {
                // Ctrl-P: history up
                let current = buf.as_string();
                if let Some(entry) = history.up(&current) {
                    buf.set(entry);
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x0E => {
                // Ctrl-N: history down
                if let Some(entry) = history.down() {
                    buf.set(&entry);
                    render_line(writer, prompt, &buf)?;
                }
            }
            0x1B => match parse_escape(reader)? {
                EscKey::Up => {
                    let current = buf.as_string();
                    if let Some(entry) = history.up(&current) {
                        buf.set(entry);
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Down => {
                    if let Some(entry) = history.down() {
                        buf.set(&entry);
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Left => {
                    if buf.move_left() {
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Right => {
                    if buf.move_right() {
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Home => {
                    if buf.move_home() {
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::End => {
                    if buf.move_end() {
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Delete => {
                    if buf.delete() {
                        render_line(writer, prompt, &buf)?;
                    }
                }
                EscKey::Unknown => {}
            },
            b if b >= 0x20 => {
                if let Some(ch) = decode_utf8_char(b, reader)? {
                    buf.insert(ch);
                    render_line(writer, prompt, &buf)?;
                }
            }
            _ => {
                // Ignore other control bytes (e.g. Tab in v1, Ctrl-G, etc.).
            }
        }
    }
}

fn read_byte<R: Read>(reader: &mut R) -> io::Result<Option<u8>> {
    let mut b = [0u8; 1];
    loop {
        match reader.read(&mut b) {
            Ok(0) => return Ok(None),
            Ok(_) => return Ok(Some(b[0])),
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
}

fn decode_utf8_char<R: Read>(first: u8, reader: &mut R) -> io::Result<Option<char>> {
    let width = if first < 0x80 {
        return Ok(Some(first as char));
    } else if (first & 0xE0) == 0xC0 {
        2
    } else if (first & 0xF0) == 0xE0 {
        3
    } else if (first & 0xF8) == 0xF0 {
        4
    } else {
        return Ok(None);
    };

    let mut bytes = [0u8; 4];
    bytes[0] = first;
    for slot in &mut bytes[1..width] {
        let Some(next) = read_byte(reader)? else {
            return Ok(None);
        };
        *slot = next;
    }
    Ok(std::str::from_utf8(&bytes[..width])
        .ok()
        .and_then(|s| s.chars().next()))
}

fn parse_escape<R: Read>(reader: &mut R) -> io::Result<EscKey> {
    let Some(next) = read_byte(reader)? else {
        return Ok(EscKey::Unknown);
    };
    match next {
        b'[' => {
            // CSI sequence: parameter bytes 0x30..=0x3F, intermediate 0x20..=0x2F, final 0x40..=0x7E
            let mut seq = Vec::with_capacity(8);
            loop {
                let Some(b) = read_byte(reader)? else {
                    return Ok(EscKey::Unknown);
                };
                seq.push(b);
                if (0x40..=0x7E).contains(&b) || seq.len() >= 16 {
                    break;
                }
            }
            Ok(match seq.as_slice() {
                b"A" => EscKey::Up,
                b"B" => EscKey::Down,
                b"C" => EscKey::Right,
                b"D" => EscKey::Left,
                b"H" | b"1~" | b"7~" => EscKey::Home,
                b"F" | b"4~" | b"8~" => EscKey::End,
                b"3~" => EscKey::Delete,
                _ => EscKey::Unknown,
            })
        }
        b'O' => {
            let Some(b) = read_byte(reader)? else {
                return Ok(EscKey::Unknown);
            };
            Ok(match b {
                b'A' => EscKey::Up,
                b'B' => EscKey::Down,
                b'C' => EscKey::Right,
                b'D' => EscKey::Left,
                b'H' => EscKey::Home,
                b'F' => EscKey::End,
                _ => EscKey::Unknown,
            })
        }
        _ => Ok(EscKey::Unknown),
    }
}

/// Sanitize a character for single-line ANSI rendering so recalled multiline history entries
/// (containing `\n`, `\r`, or control bytes) never emit raw newlines inside `\r...\x1b[K` redraws.
fn render_char(ch: char) -> char {
    if ch == '\n' || ch == '\r' || ch == '\t' || ch.is_control() {
        ' '
    } else {
        ch
    }
}

/// Approximate terminal column width of a character after [`render_char`] sanitization:
/// `0` for combining/format marks, `2` for East Asian Wide/Fullwidth & emoji, `1` otherwise.
fn char_display_width(ch: char) -> usize {
    let ch = render_char(ch);
    let cp = ch as u32;
    if cp < 0x80 {
        return 1;
    }
    // Common zero-width combining marks, joiners, directional controls, and variation selectors.
    if matches!(
        cp,
        0x0300..=0x036F
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x206F
            | 0x20D0..=0x20FF
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0xFEFF
            | 0xE0100..=0xE01EF
    ) {
        return 0;
    }
    // East Asian Wide / Fullwidth ranges and common wide emoji blocks.
    if matches!(
        cp,
        0x1100..=0x115F
            | 0x2329..=0x232A
            | 0x2E80..=0x303E
            | 0x3040..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x1F300..=0x1FAFF
            | 0x20000..=0x3FFFD
    ) {
        return 2;
    }
    1
}

fn render_line<W: Write>(writer: &mut W, prompt: &str, buf: &LineBuffer) -> io::Result<()> {
    let rendered: String = buf.chars().iter().map(|&ch| render_char(ch)).collect();
    write!(writer, "\r{prompt}{rendered}\x1b[K")?;
    let tail_cols: usize = buf
        .tail_chars()
        .iter()
        .map(|&ch| char_display_width(ch))
        .sum();
    if tail_cols > 0 {
        write!(writer, "\x1b[{tail_cols}D")?;
    }
    writer.flush()
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    #[test]
    fn line_buffer_editing_and_utf8() {
        let mut buf = LineBuffer::new();
        for ch in "héllo world".chars() {
            buf.insert(ch);
        }
        assert_eq!(buf.as_string(), "héllo world");
        assert_eq!(buf.cursor(), 11);

        assert!(buf.kill_prev_word());
        assert_eq!(buf.as_string(), "héllo ");

        assert!(buf.move_home());
        assert!(buf.move_right());
        assert!(buf.delete()); // deletes 'é'
        assert_eq!(buf.as_string(), "hllo ");

        buf.insert('e');
        assert_eq!(buf.as_string(), "hello ");

        assert!(buf.move_end());
        assert!(buf.backspace());
        assert_eq!(buf.as_string(), "hello");

        assert!(buf.move_left());
        assert!(buf.move_left());
        assert!(buf.kill_to_end());
        assert_eq!(buf.as_string(), "hel");

        buf.insert('p');
        assert!(buf.move_left());
        assert!(buf.kill_to_start());
        assert_eq!(buf.as_string(), "p");
    }

    #[test]
    fn history_navigation_dedup_and_draft_restoration() {
        let mut h = History::new(3);
        h.push("const a = 1".into());
        h.push("const a = 1".into()); // consecutive dup ignored
        h.push("   ".into()); // blank ignored
        h.push("a + 2".into());

        assert_eq!(h.up("draft"), Some("a + 2"));
        assert_eq!(h.up("a + 2"), Some("const a = 1"));
        assert_eq!(h.up("const a = 1"), Some("const a = 1")); // clamped at oldest
        assert_eq!(h.down(), Some("a + 2".to_owned()));
        assert_eq!(h.down(), Some("draft".to_owned()));
        assert_eq!(h.down(), None);

        // Capacity bound evicts oldest.
        h.push("c".into());
        h.push("d".into());
        assert_eq!(h.up(""), Some("d"));
        assert_eq!(h.up(""), Some("c"));
        assert_eq!(h.up(""), Some("a + 2"));
        assert_eq!(h.up(""), Some("a + 2"));
    }

    #[test]
    fn raw_line_handles_arrows_home_end_delete_and_utf8() {
        let mut history = History::default();
        history.push("old".into());
        // Type "ab", Left, insert "X" -> "aXb", Home, Delete -> "Xb", End, insert "é", Enter.
        let input: Vec<u8> = [
            b"ab".as_slice(),
            b"\x1b[D",
            b"X",
            b"\x1b[H",
            b"\x1b[3~",
            b"\x1b[F",
            "é".as_bytes(),
            b"\r",
        ]
        .concat();
        let mut reader = Cursor::new(input);
        let mut out = Vec::new();
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        assert_eq!(ev, ReadEvent::Line("Xbé".to_owned()));
    }

    #[test]
    fn raw_line_handles_history_ctrl_c_and_ctrl_d() {
        let mut history = History::default();
        history.push("first".into());
        history.push("second".into());

        // Up, Up, Down -> "second", Enter
        let mut reader = Cursor::new(b"\x1b[A\x1b[A\x1b[B\r".to_vec());
        let mut out = Vec::new();
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        assert_eq!(ev, ReadEvent::Line("second".to_owned()));

        // Ctrl-C -> Interrupt
        let mut reader = Cursor::new(b"abc\x03".to_vec());
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        assert_eq!(ev, ReadEvent::Interrupt);

        // Ctrl-D on empty line -> Eof
        let mut reader = Cursor::new(b"\x04".to_vec());
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        assert_eq!(ev, ReadEvent::Eof);

        // Ctrl-D on non-empty line acts as Delete: "ab", Home, Ctrl-D -> "b", Enter
        let mut reader = Cursor::new(b"ab\x01\x04\r".to_vec());
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        assert_eq!(ev, ReadEvent::Line("b".to_owned()));
    }

    #[test]
    fn piped_reader_strips_crlf_and_detects_eof() {
        let mut reader = Cursor::new(b"1 + 1\r\n2 + 2\n".to_vec());
        assert_eq!(
            read_piped_line(&mut reader).unwrap(),
            ReadEvent::Line("1 + 1".to_owned())
        );
        assert_eq!(
            read_piped_line(&mut reader).unwrap(),
            ReadEvent::Line("2 + 2".to_owned())
        );
        assert_eq!(read_piped_line(&mut reader).unwrap(), ReadEvent::Eof);
    }

    #[test]
    fn cooked_fallback_writes_prompt_and_reads_line() {
        let mut reader = Cursor::new(b"40 + 2\r\n".to_vec());
        let mut out = Vec::new();
        assert_eq!(
            read_cooked_line(&mut reader, &mut out, "> ").unwrap(),
            ReadEvent::Line("40 + 2".to_owned())
        );
        assert_eq!(String::from_utf8(out).unwrap(), "> ");
        assert_eq!(
            read_cooked_line(&mut reader, &mut Vec::new(), "> ").unwrap(),
            ReadEvent::Eof
        );
    }

    #[test]
    fn multiline_history_recall_sanitizes_display_without_raw_newlines() {
        let mut history = History::default();
        history.push("function f() {\n  return 1;\n}".into());

        // Press Up to recall the multiline entry, then Enter to submit it.
        let mut reader = Cursor::new(b"\x1b[A\r".to_vec());
        let mut out = Vec::new();
        let ev = read_raw_line(&mut reader, &mut out, "> ", &mut history).unwrap();
        // Submitted line preserves the real newlines so JS executes identically.
        assert_eq!(
            ev,
            ReadEvent::Line("function f() {\n  return 1;\n}".to_owned())
        );
        // The rendered redraw before the final `\r\n` must not contain raw `\n`.
        let rendered = String::from_utf8(out).unwrap();
        let before_submit = rendered.strip_suffix("\r\n").unwrap();
        assert!(
            !before_submit.contains('\n'),
            "redraw contained raw newline: {before_submit:?}"
        );
        assert!(before_submit.contains("function f() {   return 1; }"));
    }

    #[test]
    fn display_width_handles_wide_and_combining_chars() {
        let mut buf = LineBuffer::new();
        buf.set("a中e\u{0301}");
        // Cursor before '中': tail is ['中' (width 2), 'e' (width 1), '\u{0301}' (width 0)] = 3 cols.
        buf.move_home();
        buf.move_right();
        let mut out = Vec::new();
        render_line(&mut out, "> ", &buf).unwrap();
        let rendered = String::from_utf8(out).unwrap();
        assert!(
            rendered.ends_with("\x1b[3D"),
            "expected cursor move back 3 columns, got {rendered:?}"
        );
    }
}
