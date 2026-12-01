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

/// The module's host state: the shared registry, the id sequence, and what a ref needs.
pub(crate) struct LoopState {
    pub(crate) sources: Rc<RefCell<Sources>>,
    pub(crate) driver: Rc<RefCell<Driver>>,
    pub(crate) sender: CompletionSender,
    pub(crate) engine: Rc<ln_engine::Engine>,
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
            next: Cell::new(0),
        }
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
                    if let Err(error) = loop_state.sources.borrow_mut().add(id, mode, Box::new(source)) {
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
                    let removed = loop_state.sources.borrow_mut().remove(id as u64);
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
                    let previous = loop_state.sources.borrow_mut().set_refed(id as u64, refed);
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
