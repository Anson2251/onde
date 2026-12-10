//! `__ln_host.loop`: the primitives behind `onde:loop` (ADR-0014).
//!
//! WP2a is the poll shape. `register({ fd, drain })` publishes a descriptor; the reactor polls it
//! beside its completion channel and, when it is ready, the drain runs as a completion macrotask.
//! The run-loop shape (`wait`) lands with WP2b, where the reactor calls back into JavaScript between
//! turns — the one place the design can still go wrong, so it is deliberately not here yet.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};
use std::time::Duration;

use ln_engine::js;
use ln_error::NodeError;
use ln_sched::{CompletionSender, Driver, ErrorInfo, Mode, Source, SourceError, Sources, Waker};

use crate::host_error::throw_node_error_value;

use super::HostState;

/// A mutation that arrived while a wait or drain owned the registry, to be applied once it returns.
enum Pending {
    Add(u64, Mode, Box<dyn Source>),
    Remove(u64),
    SetRef(u64, bool),
}

/// Logical bookkeeping of registered sources, always accessible even while `Sources` is checked
/// out for `Turn::Wait` or mutably borrowed by `drain`.
#[derive(Default)]
struct SourceBook {
    entries: HashMap<u64, (Mode, bool)>,
    busy: bool,
}

impl SourceBook {
    fn has_blocking(&self) -> bool {
        self.entries.values().any(|(mode, _)| *mode == Mode::Block)
    }
}

/// The module's host state: the shared registry, the id sequence, and what a ref needs.
pub(crate) struct LoopState {
    pub(crate) sources: Rc<RefCell<Sources>>,
    pub(crate) driver: Rc<RefCell<Driver>>,
    pub(crate) sender: CompletionSender,
    /// Weak reference breaks the Engine -> JS host.loop -> LoopState -> Engine cycle so
    /// `Engine::drop` runs deterministically at isolate shutdown.
    pub(crate) engine: Weak<ln_engine::Engine>,
    book: RefCell<SourceBook>,
    /// Mutations queued from inside a wait or drain while `Sources` is busy.
    pending: RefCell<Vec<Pending>>,
    /// Errors thrown by a blocking source's `wait`, reported on the source's next drain turn.
    wait_errors: Rc<RefCell<HashMap<u64, ErrorInfo>>>,
    next: Cell<u64>,
}

impl LoopState {
    pub(crate) fn new(
        sources: Rc<RefCell<Sources>>,
        driver: Rc<RefCell<Driver>>,
        sender: CompletionSender,
        engine: Weak<ln_engine::Engine>,
    ) -> Self {
        LoopState {
            sources,
            driver,
            sender,
            engine,
            book: RefCell::new(SourceBook::default()),
            pending: RefCell::new(Vec::new()),
            wait_errors: Rc::new(RefCell::new(HashMap::new())),
            next: Cell::new(0),
        }
    }

    /// Queue a mutation for after the current wait or drain.
    fn queue(&self, operation: Pending) {
        self.pending.borrow_mut().push(operation);
    }

    /// Apply everything a wait or drain's JavaScript queued. Called with no borrow held.
    pub(crate) fn flush_pending(&self) {
        let pending: Vec<Pending> = std::mem::take(&mut *self.pending.borrow_mut());
        if pending.is_empty() {
            return;
        }
        let mut sources = self.sources.borrow_mut();
        for operation in pending {
            match operation {
                Pending::Add(id, mode, source) => {
                    let _ = sources.add(id, mode, source);
                }
                Pending::Remove(id) => {
                    let _ = sources.remove(id);
                }
                Pending::SetRef(id, refed) => {
                    let _ = sources.set_refed(id, refed);
                }
            }
        }
    }

    /// Check out the registry for `Turn::Wait` while keeping logical state in `book` so nested
    /// `register`/`unregister`/`setRef` calls observe active sources accurately.
    pub(crate) fn begin_wait(&self) -> Sources {
        self.book.borrow_mut().busy = true;
        std::mem::take(&mut *self.sources.borrow_mut())
    }

    /// Return the registry after `Turn::Wait` and apply any mutations queued during `wait`.
    pub(crate) fn end_wait(&self, sources: Sources) {
        self.sources.borrow_mut().absorb(sources);
        self.book.borrow_mut().busy = false;
        self.flush_pending();
    }

    /// Unregister one source by id, updating external refs immediately.
    fn remove_source(&self, id: u64) -> bool {
        let mut book = self.book.borrow_mut();
        let Some((_, was_refed)) = book.entries.remove(&id) else {
            return false;
        };
        let busy = book.busy;
        drop(book);
        if was_refed {
            self.driver.borrow_mut().unref_external();
        }
        if busy {
            self.queue(Pending::Remove(id));
        } else {
            let _ = self.sources.borrow_mut().remove(id);
        }
        true
    }

    /// Drop every registered source and release all external refs (idempotent teardown).
    pub(crate) fn clear(&self) {
        let mut book = self.book.borrow_mut();
        let refed_count = book.entries.values().filter(|(_, refed)| *refed).count();
        book.entries.clear();
        book.busy = false;
        drop(book);
        for _ in 0..refed_count {
            self.driver.borrow_mut().unref_external();
        }
        self.pending.borrow_mut().clear();
        self.wait_errors.borrow_mut().clear();
        self.sources.borrow_mut().clear();
    }

    /// Drain one source, then apply whatever its handler queued. If `wait` or `drain` threw, the
    /// source is unregistered so the failure is reported once (ADR-0014 §2.6).
    pub(crate) fn drain_source(&self, id: u64, budget: usize) -> Option<Result<(), ErrorInfo>> {
        if let Some(error) = self.wait_errors.borrow_mut().remove(&id) {
            self.remove_source(id);
            return Some(Err(error));
        }
        self.book.borrow_mut().busy = true;
        let outcome = self.sources.borrow_mut().drain(id, budget);
        self.book.borrow_mut().busy = false;
        self.flush_pending();
        if matches!(outcome, Some(Err(_))) {
            self.remove_source(id);
        }
        outcome
    }

    /// Mint a source id inside the range the runtime reserves for sources.
    fn mint(&self) -> u64 {
        let id = crate::SOURCE_COMPLETION_BASE + self.next.get();
        self.next.set(self.next.get() + 1);
        id
    }
}

struct JsSource {
    id: u64,
    engine: Weak<ln_engine::Engine>,
    drain: js::Persistent<js::Function<'static>>,
    /// Present for a blocking source: `wait(ms, waker)`, where `-1` ms means "no deadline".
    wait: Option<js::Persistent<js::Function<'static>>>,
    fd: i32,
    refed: Cell<bool>,
    /// Shared error table for throwing `wait` callbacks so errors survive re-entrant unregister.
    wait_errors: Rc<RefCell<HashMap<u64, ErrorInfo>>>,
}

impl Source for JsSource {
    fn poll_fds(&self) -> Vec<i32> {
        if self.wait.is_some() {
            // A blocking source owns the thread's sleep; it has no descriptor of its own.
            return Vec::new();
        }
        vec![self.fd]
    }

    fn wait(&mut self, timeout: Option<Duration>, waker: &Waker) -> bool {
        let Some(wait) = self.wait.clone() else {
            return false;
        };
        let Some(engine) = self.engine.upgrade() else {
            return false;
        };
        let milliseconds = match timeout {
            Some(timeout) if timeout.is_zero() => 0.0,
            Some(timeout) => timeout.as_millis().max(1).min(i32::MAX as u128) as f64,
            None => -1.0,
        };
        let waker_fd = waker.fd() as f64;
        let signal_fd = waker.signal_fd() as f64;

        let outcome = engine.with_ctx(move |ctx| match wait.restore(&ctx) {
            Ok(function) => match function.call::<_, bool>((milliseconds, waker_fd, signal_fd)) {
                Ok(pending) => Ok(pending),
                Err(error) => Err(crate::info_from_caught(&ln_engine::caught_from_js_error(
                    &ctx, error,
                ))),
            },
            Err(error) => Err(crate::info_from_caught(&ln_engine::caught_from_js_error(
                &ctx, error,
            ))),
        });

        match outcome {
            Ok(pending) => pending,
            Err(error) => {
                self.wait_errors.borrow_mut().insert(self.id, error);
                true
            }
        }
    }

    fn drain(&mut self, budget: usize) -> Result<(), ErrorInfo> {
        let Some(engine) = self.engine.upgrade() else {
            return Ok(());
        };
        let function = self.drain.clone();
        engine.with_ctx(move |ctx| {
            let function = match function.restore(&ctx) {
                Ok(function) => function,
                Err(error) => {
                    let caught = ln_engine::caught_from_js_error(&ctx, error);
                    return Err(crate::info_from_caught(&caught));
                }
            };
            match function.call::<_, js::Value>((budget as f64,)) {
                Ok(_) => Ok(()),
                Err(error) => {
                    let caught = ln_engine::caught_from_js_error(&ctx, error);
                    Err(crate::info_from_caught(&caught))
                }
            }
        })
    }

    fn refed(&self) -> bool {
        self.refed.get()
    }

    fn set_refed(&mut self, refed: bool) {
        self.refed.set(refed);
    }
}

pub(super) fn install<'js>(
    ctx: &js::Ctx<'js>,
    host: &js::Object<'js>,
    state: &HostState,
) -> js::Result<()> {
    let loop_state = state.loop_sources.clone();
    let is_worker = state.worker.is_some();
    let module = js::Object::new(ctx.clone())?;

    {
        let loop_state = loop_state.clone();
        let permit = state.permit.clone();
        module.set(
            "register",
            js::Function::new(
                ctx.clone(),
                move |ctx: js::Ctx<'js>,
                      fd: i32,
                      drain: js::Function<'js>,
                      wait: Option<js::Function<'js>>,
                      refed: bool|
                      -> js::Result<f64> {
                    if is_worker {
                        return Err(throw_node_error_value(
                            &ctx,
                            &NodeError::new(
                                "ERR_LOOP_NO_REACTOR",
                                "onde:loop sources belong to the main isolate; a worker has no reactor",
                            ),
                        ));
                    }

                    let mode = if wait.is_some() {
                        Mode::Block
                    } else {
                        Mode::Poll
                    };
                    if mode == Mode::Poll {
                        if fd < 0 {
                            return Err(throw_node_error_value(
                                &ctx,
                                &NodeError::new(
                                    "ERR_LOOP_INVALID_FD",
                                    "a poll source needs a non-negative descriptor",
                                ),
                            ));
                        }
                        permit
                            .check_fd(fd, ln_io::FdNeed::Read)
                            .map_err(|error| throw_node_error_value(&ctx, &error))?;
                    }

                    let (id, busy) = {
                        let mut book = loop_state.book.borrow_mut();
                        if mode == Mode::Block && book.has_blocking() {
                            return Err(throw_node_error_value(
                                &ctx,
                                &NodeError::new(
                                    "ERR_LOOP_SOURCE_CONFLICT",
                                    "only one blocking loop source can own the thread at a time",
                                ),
                            ));
                        }
                        let id = loop_state.mint();
                        book.entries.insert(id, (mode, refed));
                        (id, book.busy)
                    };

                    let source = JsSource {
                        id,
                        engine: loop_state.engine.clone(),
                        drain: js::Persistent::save(&ctx, drain),
                        wait: wait.map(|wait| js::Persistent::save(&ctx, wait)),
                        fd,
                        refed: Cell::new(refed),
                        wait_errors: loop_state.wait_errors.clone(),
                    };
                    let boxed: Box<dyn Source> = Box::new(source);

                    if busy {
                        loop_state.queue(Pending::Add(id, mode, boxed));
                    } else if let Err(error) = loop_state.sources.borrow_mut().add(id, mode, boxed)
                    {
                        loop_state.book.borrow_mut().entries.remove(&id);
                        let (code, message) = match error {
                            SourceError::Conflict => (
                                "ERR_LOOP_SOURCE_CONFLICT",
                                "only one blocking loop source can own the thread at a time",
                            ),
                            SourceError::Duplicate => (
                                "ERR_LOOP_SOURCE_EXISTS",
                                "a loop source with this id is already registered",
                            ),
                        };
                        return Err(throw_node_error_value(&ctx, &NodeError::new(code, message)));
                    }

                    if refed {
                        loop_state.driver.borrow_mut().ref_external();
                    }
                    Ok(id as f64)
                },
            )?,
        )?;
    }

    {
        let loop_state = loop_state.clone();
        module.set(
            "unregister",
            js::Function::new(
                ctx.clone(),
                move |_ctx: js::Ctx<'js>, id: f64| -> js::Result<bool> {
                    Ok(loop_state.remove_source(id as u64))
                },
            )?,
        )?;
    }

    {
        let loop_state = loop_state.clone();
        module.set(
            "setRef",
            js::Function::new(
                ctx.clone(),
                move |_ctx: js::Ctx<'js>, id: f64, refed: bool| -> js::Result<bool> {
                    let id = id as u64;
                    let (previous, busy) = {
                        let mut book = loop_state.book.borrow_mut();
                        let Some((_, entry_refed)) = book.entries.get_mut(&id) else {
                            return Ok(false);
                        };
                        let previous = *entry_refed;
                        *entry_refed = refed;
                        (previous, book.busy)
                    };
                    if previous != refed {
                        if refed {
                            loop_state.driver.borrow_mut().ref_external();
                        } else {
                            loop_state.driver.borrow_mut().unref_external();
                        }
                    }
                    if busy {
                        loop_state.queue(Pending::SetRef(id, refed));
                    } else {
                        let _ = loop_state.sources.borrow_mut().set_refed(id, refed);
                    }
                    Ok(true)
                },
            )?,
        )?;
    }

    {
        let sender = loop_state.sender.clone();
        module.set(
            "wake",
            js::Function::new(ctx.clone(), move || {
                sender.wake();
            })?,
        )?;
    }

    host.set("loop", module)?;
    Ok(())
}
