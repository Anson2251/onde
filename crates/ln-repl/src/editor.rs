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

    pub fn len(&self) -> usize {
        self.chars.len()
    }

    pub fn cursor(&self) -> usize {
        self.cursor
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

        let _raw = RawModeGuard::enter()?;
        let stdin = io::stdin();
        let stdout = io::stdout();
        let mut reader = stdin.lock();
        let mut writer = stdout.lock();
        read_raw_line(&mut reader, &mut writer, prompt, &mut self.history)
    }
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

fn render_line<W: Write>(writer: &mut W, prompt: &str, buf: &LineBuffer) -> io::Result<()> {
    write!(writer, "\r{prompt}{}\x1b[K", buf.as_string())?;
    let tail = buf.len().saturating_sub(buf.cursor());
    if tail > 0 {
        write!(writer, "\x1b[{tail}D")?;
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
}
