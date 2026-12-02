//! `__ln_host.loop`: the primitives behind `onde:loop` (ADR-0014).
//!
//! WP2a is the poll shape. `register({ fd, drain })` publishes a descriptor; the reactor polls it
//! beside its completion channel and, when it is ready, the drain runs as a completion macrotask.
//! The run-loop shape (`wait`) lands with WP2b, where the reactor calls back into JavaScript between
//! turns — the one place the design can still go wrong, so it is deliberately not here yet.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use ln_engine::js;
use ln_error::NodeError;
use ln_sched::{CompletionSender, Driver, ErrorInfo, Mode, Source, SourceError, Sources, Waker};

use crate::host_error::throw_node_error_value;

use super::HostState;

/// A mutation that arrived while a drain held the registry, to be applied once it returns.
enum Pending {
    Add(u64, Mode, Box<dyn Source>, bool),
    Remove(u64),
    SetRef(u64, bool),
}

/// The module's host state: the shared registry, the id sequence, and what a ref needs.
pub(crate) struct LoopState {
    pub(crate) sources: Rc<RefCell<Sources>>,
    pub(crate) driver: Rc<RefCell<Driver>>,
    pub(crate) sender: CompletionSender,
    pub(crate) engine: Rc<ln_engine::Engine>,
    /// Mutations queued from inside a drain, which holds the registry while it calls JavaScript.
    pending: RefCell<Vec<Pending>>,
    next: Cell<u64>,
}

impl LoopState {
    pub(crate) fn new(
        sources: Rc<RefCell<Sources>>,
        driver: Rc<RefCell<Driver>>,
        sender: CompletionSender,
        engine: Rc<ln_engine::Engine>,
    ) -> Self {
        LoopState {
            sources,
            driver,
            sender,
            engine,
            pending: RefCell::new(Vec::new()),
            next: Cell::new(0),
        }
    }

    /// Queue a mutation for after the current drain. The drain calls JavaScript, and a handler that
    /// unregisters its own source (the window-close path) is the normal case, not an error.
    fn queue(&self, operation: Pending) {
        self.pending.borrow_mut().push(operation);
    }

    /// Apply everything a drain's JavaScript queued. Called with no borrow held.
    pub(crate) fn flush_pending(&self) {
        let pending: Vec<Pending> = std::mem::take(&mut *self.pending.borrow_mut());
        for operation in pending {
            match operation {
                Pending::Add(id, mode, source, refed) => {
                    let added = self.sources.borrow_mut().add(id, mode, source).is_ok();
                    if added && refed {
                        self.driver.borrow_mut().ref_external();
                    }
                }
                Pending::Remove(id) => {
                    let removed = self.sources.borrow_mut().remove(id);
                    if let Some(source) = removed {
                        if source.refed() {
                            self.driver.borrow_mut().unref_external();
                        }
                    }
                }
                Pending::SetRef(id, refed) => {
                    let previous = self.sources.borrow_mut().set_refed(id, refed);
                    if let Some(previous) = previous {
                        if previous != refed {
                            if refed {
                                self.driver.borrow_mut().ref_external();
                            } else {
                                self.driver.borrow_mut().unref_external();
                            }
                        }
                    }
                }
            }
        }
    }

    /// Drain one source, then apply whatever its handler queued. The registry borrow is released
    /// before the queued work runs, which is what keeps a re-entrant unregister from panicking.
    pub(crate) fn drain_source(&self, id: u64, budget: usize) -> Option<Result<(), ErrorInfo>> {
        let outcome = self.sources.borrow_mut().drain(id, budget);
        self.flush_pending();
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
    engine: Rc<ln_engine::Engine>,
    drain: js::Persistent<js::Function<'static>>,
    /// Present for a blocking source: `wait(ms, waker)`, where `-1` ms means "no deadline".
    wait: Option<js::Persistent<js::Function<'static>>>,
    fd: i32,
    refed: Cell<bool>,
    /// A throwing `wait` is reported by the next drain, which the runtime routes as a turn.
    pending_error: Option<ErrorInfo>,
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
        let engine = self.engine.clone();
        let milliseconds = match timeout {
            Some(timeout) => timeout.as_millis().min(i32::MAX as u128) as f64,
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
                self.pending_error = Some(error);
                true
            }
        }
    }

    fn drain(&mut self, budget: usize) -> Result<(), ErrorInfo> {
        if let Some(error) = self.pending_error.take() {
            return Err(error);
        }
        let engine = self.engine.clone();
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
                    if mode == Mode::Poll && fd < 0 {
                        return Err(throw_node_error_value(
                            &ctx,
                            &NodeError::new(
                                "ERR_LOOP_INVALID_FD",
                                "a poll source needs a non-negative descriptor",
                            ),
                        ));
                    }

                    let id = loop_state.mint();
                    let source = JsSource {
                        engine: loop_state.engine.clone(),
                        drain: js::Persistent::save(&ctx, drain),
                        wait: wait.map(|wait| js::Persistent::save(&ctx, wait)),
                        fd,
                        refed: Cell::new(refed),
                        pending_error: None,
                    };
                    let boxed: Box<dyn Source> = Box::new(source);
                    match loop_state.sources.try_borrow_mut() {
                        Ok(mut sources) => {
                            if let Err(error) = sources.add(id, mode, boxed) {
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
                            drop(sources);
                            if refed {
                                loop_state.driver.borrow_mut().ref_external();
                            }
                        }
                        // Registering from inside a drain: apply once the drain returns.
                        Err(_) => loop_state.queue(Pending::Add(id, mode, boxed, refed)),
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
                    let removed = match loop_state.sources.try_borrow_mut() {
                        Ok(mut sources) => sources.remove(id as u64),
                        // The window-close path: unregister runs from inside the source's own drain.
                        Err(_) => {
                            loop_state.queue(Pending::Remove(id as u64));
                            return Ok(true);
                        }
                    };
                    match removed {
                        Some(source) => {
                            if source.refed() {
                                loop_state.driver.borrow_mut().unref_external();
                            }
                            Ok(true)
                        }
                        None => Ok(false),
                    }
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
                    let previous = match loop_state.sources.try_borrow_mut() {
                        Ok(mut sources) => sources.set_refed(id as u64, refed),
                        Err(_) => {
                            loop_state.queue(Pending::SetRef(id as u64, refed));
                            return Ok(true);
                        }
                    };
                    match previous {
                        Some(previous) => {
                            if previous != refed {
                                if refed {
                                    loop_state.driver.borrow_mut().ref_external();
                                } else {
                                    loop_state.driver.borrow_mut().unref_external();
                                }
                            }
                            Ok(true)
                        }
                        None => Ok(false),
                    }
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
