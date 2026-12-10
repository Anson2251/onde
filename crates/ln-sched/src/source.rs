//! Loop sources: participants in the loop's only blocking point (ADR-0014).
//!
//! The loop blocks in exactly one place — [`crate::driver::Reactor::wait`]. A native library that
//! owns an event loop of its own (Cocoa, GTK, PipeWire) cannot join that wait unless the runtime
//! offers a seam, and a plugin cannot call into the runtime (ADR-0012). A source is that seam: a
//! small object the runtime asks for a deadline, or hands the block to, or drains afterwards.
//!
//! Two shapes share one trait. A [`Mode::Poll`] source publishes descriptors and the reactor polls
//! them alongside its completion channel; a [`Mode::Block`] source owns the thread's sleep, because
//! its loop cannot be polled. At most one blocking source may be registered — the main thread has
//! one run loop — and a second registration is [`SourceError::Conflict`], not a merge.
//!
//! `wait` must never run application code. It queues; the runtime calls [`Sources::drain`] as a
//! normal completion turn, so source events are ordered like I/O and never run nested inside the
//! reactor's block.

use std::os::raw::c_int;
#[cfg(unix)]
use std::sync::Arc;
use std::time::Duration;

/// Identity of a registered source. The runtime assigns it; it doubles as the completion id the
/// reactor returns when the source has events pending.
pub type SourceId = u64;

/// How the reactor treats a source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// The reactor polls [`Source::poll_fds`]; the source never blocks.
    Poll,
    /// The source owns the block through [`Source::wait`]. At most one may exist.
    Block,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceError {
    /// A blocking source is already registered.
    Conflict,
    /// A source with this id is already registered.
    Duplicate,
}

/// A participant in the loop's blocking point.
pub trait Source {
    /// Descriptors the reactor should poll. Empty for a run-loop source.
    fn poll_fds(&self) -> Vec<c_int> {
        Vec::new()
    }

    /// Time until this source needs attention, if it has a deadline of its own.
    fn timeout(&self) -> Option<Duration> {
        None
    }

    /// Own the block until `timeout`, the waker fires, or an event arrives.
    ///
    /// Returns true when an event is pending. It must not call into JavaScript: queuing is the
    /// contract, and [`Source::drain`] delivers later.
    fn wait(&mut self, _timeout: Option<Duration>, _waker: &Waker) -> bool {
        false
    }

    /// Deliver queued events. Called by the runtime as a normal turn, never inside [`Source::wait`].
    /// An error is reported by the runtime like a throwing callback.
    fn drain(&mut self, budget: usize) -> Result<(), crate::ErrorInfo>;

    /// Whether this source keeps the loop alive. A window refs; a background watcher may not.
    fn refed(&self) -> bool {
        true
    }

    /// Change the ref state. The runtime mirrors it into the driver's external refs.
    fn set_refed(&mut self, _refed: bool) {}
}

struct Entry {
    id: SourceId,
    mode: Mode,
    source: Box<dyn Source>,
}

/// The registered sources, in registration order.
#[derive(Default)]
pub struct Sources {
    entries: Vec<Entry>,
}

impl Sources {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    /// Register a source. Fails when the id is taken or a second blocking source is asked for.
    pub fn add(
        &mut self,
        id: SourceId,
        mode: Mode,
        source: Box<dyn Source>,
    ) -> Result<(), SourceError> {
        if self.entries.iter().any(|entry| entry.id == id) {
            return Err(SourceError::Duplicate);
        }
        if mode == Mode::Block && self.entries.iter().any(|entry| entry.mode == Mode::Block) {
            return Err(SourceError::Conflict);
        }
        self.entries.push(Entry { id, mode, source });
        Ok(())
    }

    /// Remove a source and hand it back, so the caller can drain or close it in order.
    pub fn remove(&mut self, id: SourceId) -> Option<Box<dyn Source>> {
        let position = self.entries.iter().position(|entry| entry.id == id)?;
        Some(self.entries.remove(position).source)
    }

    /// Merge back a registry that was taken out for the duration of a blocking wait. Preserves
    /// uniqueness and the single-blocking-source invariant even if both sides were mutated.
    pub fn absorb(&mut self, other: Sources) {
        for entry in other.entries {
            if self.entries.iter().any(|existing| existing.id == entry.id) {
                continue;
            }
            if entry.mode == Mode::Block
                && self
                    .entries
                    .iter()
                    .any(|existing| existing.mode == Mode::Block)
            {
                continue;
            }
            self.entries.push(entry);
        }
    }

    /// Remove every source. Used at teardown, before the toolkit closes.
    pub fn clear(&mut self) -> Vec<(SourceId, Box<dyn Source>)> {
        self.entries
            .drain(..)
            .map(|entry| (entry.id, entry.source))
            .collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The earliest deadline any source cares about.
    pub fn timeout(&self) -> Option<Duration> {
        self.entries
            .iter()
            .filter_map(|entry| entry.source.timeout())
            .min()
    }

    /// How many registered sources ref the loop.
    pub fn refs(&self) -> usize {
        self.entries
            .iter()
            .filter(|entry| entry.source.refed())
            .count()
    }

    /// True when a blocking source is registered.
    pub fn has_blocking(&self) -> bool {
        self.entries.iter().any(|entry| entry.mode == Mode::Block)
    }

    /// The blocking source, if one is registered.
    pub fn blocking_mut(&mut self) -> Option<(SourceId, &mut (dyn Source + '_))> {
        for entry in self.entries.iter_mut() {
            if entry.mode == Mode::Block {
                return Some((entry.id, entry.source.as_mut()));
            }
        }
        None
    }

    /// `(id, fd)` pairs for every pollable source.
    pub fn pollable(&self) -> Vec<(SourceId, c_int)> {
        self.entries
            .iter()
            .filter(|entry| entry.mode == Mode::Poll)
            .flat_map(|entry| {
                entry
                    .source
                    .poll_fds()
                    .into_iter()
                    .map(move |fd| (entry.id, fd))
            })
            .collect()
    }

    /// Change a source's ref state. Returns the previous state, or `None` for an unknown id.
    pub fn set_refed(&mut self, id: SourceId, refed: bool) -> Option<bool> {
        let entry = self.entries.iter_mut().find(|entry| entry.id == id)?;
        let previous = entry.source.refed();
        entry.source.set_refed(refed);
        Some(previous)
    }

    /// Deliver one source's queued events as a normal turn. `None` means the id is not registered
    /// (a stale completion for a source unregistered in the meantime).
    pub fn drain(&mut self, id: SourceId, budget: usize) -> Option<Result<(), crate::ErrorInfo>> {
        match self.entries.iter_mut().find(|entry| entry.id == id) {
            Some(entry) => Some(entry.source.drain(budget)),
            None => None,
        }
    }
}

/// The wake channel a source receives.
///
/// `fd()` is the read end a wait polls or watches: the runtime signals it when the loop has work.
/// `signal(fd)` is the write end, so a source that queues an event itself (an NSTimer fired during
/// its wait, a message queued by a native callback) can cut the wait short without waiting for the
/// deadline. Both are `-1` on platforms without a waker.
#[derive(Debug, Clone, Copy)]
pub struct Waker {
    fd: c_int,
    signal: c_int,
}

impl Waker {
    /// The descriptor to poll or watch.
    pub fn fd(&self) -> c_int {
        self.fd
    }

    /// The descriptor to write to when the source has queued an event.
    pub fn signal_fd(&self) -> c_int {
        self.signal
    }
}

/// Owned Unix file descriptor closed exactly once when its last handle drops.
#[cfg(unix)]
#[derive(Debug)]
struct WakerFd(c_int);

#[cfg(unix)]
impl WakerFd {
    fn raw(&self) -> c_int {
        self.0
    }
}

#[cfg(unix)]
impl Drop for WakerFd {
    fn drop(&mut self) {
        unsafe {
            libc::close(self.0);
        }
    }
}

/// The runtime side of the wake channel.
#[derive(Debug)]
pub struct WakerPipe {
    #[cfg(unix)]
    read: WakerFd,
    #[cfg(unix)]
    write: Arc<WakerFd>,
    #[cfg(not(unix))]
    _private: (),
}

impl WakerPipe {
    /// Create the channel. A failure here is fatal for the loop, so callers panic rather than run
    /// without a waker.
    pub fn new() -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            let mut fds = [0 as c_int; 2];
            let rc = unsafe { libc::pipe(fds.as_mut_ptr()) };
            if rc != 0 {
                return Err(std::io::Error::last_os_error());
            }
            let read = WakerFd(fds[0]);
            let write = Arc::new(WakerFd(fds[1]));
            for fd in [read.raw(), write.raw()] {
                let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
                if flags < 0
                    || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
                {
                    return Err(std::io::Error::last_os_error());
                }
                let fd_flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
                if fd_flags < 0
                    || unsafe { libc::fcntl(fd, libc::F_SETFD, fd_flags | libc::FD_CLOEXEC) } < 0
                {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(WakerPipe { read, write })
        }
        #[cfg(not(unix))]
        {
            Ok(WakerPipe { _private: () })
        }
    }

    /// The readable end, for polling.
    pub fn read_fd(&self) -> c_int {
        #[cfg(unix)]
        {
            self.read.raw()
        }
        #[cfg(not(unix))]
        {
            -1
        }
    }

    /// The waker handed to a source: the read end to watch, the write end to signal.
    pub fn waker(&self) -> Waker {
        #[cfg(unix)]
        {
            Waker {
                fd: self.read.raw(),
                signal: self.write.raw(),
            }
        }
        #[cfg(not(unix))]
        {
            Waker { fd: -1, signal: -1 }
        }
    }

    /// A writer for [`crate::driver::CompletionSender`]. Shares the write end via `Arc` without
    /// duplicating file descriptors.
    pub fn writer(&self) -> WakerWriter {
        #[cfg(unix)]
        {
            WakerWriter {
                fd: Arc::clone(&self.write),
            }
        }
        #[cfg(not(unix))]
        {
            WakerWriter { _private: () }
        }
    }

    /// Consume pending wake bytes so the next wait blocks again.
    pub fn drain(&mut self) {
        #[cfg(unix)]
        {
            let mut buffer = [0u8; 64];
            loop {
                let read = unsafe {
                    libc::read(
                        self.read.raw(),
                        buffer.as_mut_ptr() as *mut libc::c_void,
                        buffer.len(),
                    )
                };
                if read <= 0 {
                    break;
                }
            }
        }
    }
}

/// The write side held by [`crate::driver::CompletionSender`].
///
/// Cloning shares the same underlying file descriptor through an `Arc` rather than duplicating FDs.
#[derive(Debug, Clone)]
pub struct WakerWriter {
    #[cfg(unix)]
    fd: Arc<WakerFd>,
    #[cfg(not(unix))]
    _private: (),
}

impl WakerWriter {
    /// Signal the loop. Safe to call from any thread: a one-byte write to a self-pipe.
    pub fn wake(&self) {
        #[cfg(unix)]
        {
            let byte = [1u8];
            unsafe {
                libc::write(self.fd.raw(), byte.as_ptr() as *const libc::c_void, 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Countdown {
        remaining: usize,
        refed: bool,
        drained: usize,
    }

    impl Source for Countdown {
        fn timeout(&self) -> Option<Duration> {
            Some(Duration::from_millis(self.remaining as u64))
        }

        fn drain(&mut self, _budget: usize) -> Result<(), crate::ErrorInfo> {
            self.drained += 1;
            Ok(())
        }

        fn refed(&self) -> bool {
            self.refed
        }
    }

    fn countdown(ms: usize) -> Box<dyn Source> {
        Box::new(Countdown {
            remaining: ms,
            refed: true,
            drained: 0,
        })
    }

    #[test]
    fn a_second_blocking_source_is_a_conflict() {
        let mut sources = Sources::new();
        sources.add(1, Mode::Block, countdown(10)).expect("first");
        assert_eq!(
            sources.add(2, Mode::Block, countdown(10)),
            Err(SourceError::Conflict)
        );
        // A poll source beside the blocking one is fine.
        sources
            .add(3, Mode::Poll, countdown(10))
            .expect("poll beside block");
    }

    #[test]
    fn duplicate_ids_are_refused() {
        let mut sources = Sources::new();
        sources.add(1, Mode::Poll, countdown(10)).expect("first");
        assert_eq!(
            sources.add(1, Mode::Poll, countdown(10)),
            Err(SourceError::Duplicate)
        );
    }

    #[test]
    fn the_earliest_source_deadline_wins() {
        let mut sources = Sources::new();
        sources.add(1, Mode::Poll, countdown(50)).expect("first");
        sources.add(2, Mode::Poll, countdown(5)).expect("second");
        assert_eq!(sources.timeout(), Some(Duration::from_millis(5)));
    }

    #[test]
    fn refs_count_only_refed_sources() {
        let mut sources = Sources::new();
        sources.add(1, Mode::Poll, countdown(10)).expect("first");
        sources
            .add(
                2,
                Mode::Poll,
                Box::new(Countdown {
                    remaining: 10,
                    refed: false,
                    drained: 0,
                }),
            )
            .expect("second");
        assert_eq!(sources.refs(), 1);
    }

    #[test]
    fn drain_reaches_only_the_named_source() {
        let mut sources = Sources::new();
        sources.add(1, Mode::Poll, countdown(10)).expect("first");
        assert!(sources.drain(1, 8).is_some());
        assert!(sources.drain(9, 8).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn the_waker_signals_a_blocked_reader() {
        let mut pipe = WakerPipe::new().expect("pipe");
        let writer = pipe.writer();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(5));
            writer.wake();
        });

        let mut pollfd = libc::pollfd {
            fd: pipe.read_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        let ready = unsafe { libc::poll(&mut pollfd, 1, 2000) };
        handle.join().expect("writer thread");
        assert_eq!(ready, 1);
        assert_ne!(pollfd.revents & libc::POLLIN, 0);

        pipe.drain();
        let mut again = libc::pollfd {
            fd: pipe.read_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        assert_eq!(unsafe { libc::poll(&mut again, 1, 0) }, 0);
    }

    #[cfg(unix)]
    #[test]
    fn cloning_waker_writer_shares_fd_with_cloexec() {
        let pipe = WakerPipe::new().expect("pipe");
        let w1 = pipe.writer();
        let w2 = w1.clone();
        let w3 = w2.clone();

        // All clones share the exact same underlying write FD (no dup() per clone).
        assert_eq!(w1.fd.raw(), w2.fd.raw());
        assert_eq!(w2.fd.raw(), w3.fd.raw());
        assert_eq!(w1.fd.raw(), pipe.waker().signal_fd());

        // Both ends have FD_CLOEXEC and O_NONBLOCK set.
        for fd in [pipe.read_fd(), w1.fd.raw()] {
            let fd_flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
            assert!(fd_flags >= 0);
            assert_ne!(fd_flags & libc::FD_CLOEXEC, 0, "fd {fd} missing FD_CLOEXEC");
            let fl_flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
            assert!(fl_flags >= 0);
            assert_ne!(fl_flags & libc::O_NONBLOCK, 0, "fd {fd} missing O_NONBLOCK");
        }

        // Dropping clones does not close the shared FD while another handle exists.
        drop(w3);
        drop(w2);
        w1.wake();
        let mut pollfd = libc::pollfd {
            fd: pipe.read_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        assert_eq!(unsafe { libc::poll(&mut pollfd, 1, 100) }, 1);
    }

    #[test]
    fn absorb_preserves_single_blocking_and_unique_id_invariants() {
        let mut target = Sources::new();
        target.add(1, Mode::Block, countdown(10)).expect("block 1");
        target.add(2, Mode::Poll, countdown(10)).expect("poll 2");

        let mut other = Sources::new();
        other.add(3, Mode::Block, countdown(5)).expect("block 3");
        other.add(2, Mode::Poll, countdown(5)).expect("dup 2");
        other.add(4, Mode::Poll, countdown(5)).expect("poll 4");

        target.absorb(other);
        // Block 3 and dup 2 were rejected; poll 4 was absorbed.
        assert_eq!(target.len(), 3);
        assert!(target.has_blocking());
        assert!(target.remove(1).is_some());
        assert!(!target.has_blocking());
        assert!(target.remove(4).is_some());
        assert!(target.remove(3).is_none());
    }
}
