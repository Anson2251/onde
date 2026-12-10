//! Minimal TTY detection and Unix `termios` raw-mode RAII guard (ADR-0016).
//!
//! Raw mode is entered strictly for the duration of a single `Editor::read_line` call and restored
//! by [`RawModeGuard::drop`] before any JavaScript runs, so JS output, Ctrl-C `SIGINT` delivery,
//! and child processes always see a normal cooked terminal.

use std::io::{self, IsTerminal};

/// True when standard input is attached to an interactive terminal.
pub fn stdin_is_tty() -> bool {
    io::stdin().is_terminal()
}

/// True when standard output is attached to an interactive terminal.
pub fn stdout_is_tty() -> bool {
    io::stdout().is_terminal()
}

#[cfg(unix)]
pub struct RawModeGuard {
    fd: libc::c_int,
    saved: libc::termios,
}

#[cfg(unix)]
impl RawModeGuard {
    /// Put standard input into raw mode and return a guard that restores the prior `termios` on
    /// drop.
    pub fn enter() -> io::Result<Self> {
        let fd = libc::STDIN_FILENO;
        let mut saved = std::mem::MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `saved` is a valid out-pointer for `tcgetattr` on `STDIN_FILENO`.
        if unsafe { libc::tcgetattr(fd, saved.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `tcgetattr` succeeded and initialized `saved`.
        let saved = unsafe { saved.assume_init() };

        let mut raw = saved;
        // Disable canonical line buffering, echo, signal generation (we handle Ctrl-C/D as bytes
        // during line editing), extended input processing, flow control, and CR-to-NL mapping.
        // Keep `OPOST` enabled so output newlines stay well-behaved across terminals.
        raw.c_iflag &= !(libc::BRKINT | libc::ICRNL | libc::INPCK | libc::ISTRIP | libc::IXON);
        raw.c_cflag |= libc::CS8;
        raw.c_lflag &= !(libc::ECHO | libc::ICANON | libc::IEXTEN | libc::ISIG);
        raw.c_cc[libc::VMIN] = 1;
        raw.c_cc[libc::VTIME] = 0;

        // SAFETY: `raw` is a valid `termios` derived from `saved`. `TCSANOW` avoids discarding
        // unread input that may already be buffered (e.g. fast paste).
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &raw) } != 0 {
            return Err(io::Error::last_os_error());
        }

        Ok(Self { fd, saved })
    }
}

#[cfg(unix)]
impl Drop for RawModeGuard {
    fn drop(&mut self) {
        // SAFETY: restores the exact `termios` saved in `enter()`.
        unsafe {
            libc::tcsetattr(self.fd, libc::TCSANOW, &self.saved);
        }
    }
}

#[cfg(not(unix))]
pub struct RawModeGuard;

#[cfg(not(unix))]
impl RawModeGuard {
    pub fn enter() -> io::Result<Self> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "raw terminal mode is only supported on Unix",
        ))
    }
}
