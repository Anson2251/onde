//! Interactive REPL evaluation seam on [`Isolate`] (ADR-0016).
//!
//! Each REPL turn evaluates user input in persistent global scope with top-level `await` enabled
//! (`JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_ASYNC`), drains microtasks and event-loop turns until the
//! turn's Promise settles (or is interrupted by Ctrl-C / `process.exit`), updates `globalThis._`
//! and `globalThis._error`, and formats values with `util.inspect`.
//!
//! No new properties are added to `__ln_host` or `globalThis.__ln_*`; `util.inspect` is reached
//! through the existing frozen `__ln_builtin_exports("util")` binding.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ln_engine::{js, CaughtError};
use ln_sched::{Origin, Turn};

use crate::{modules, run_callback, BudgetHit, Failure, Isolate, KIND_IMMEDIATE, KIND_TIMER};

/// Maximum blocking slice during a REPL `Turn::Wait`, so a Ctrl-C `SIGINT` cancelling the isolate
/// wakes the loop promptly even when awaiting a long timer or I/O handle.
const REPL_WAIT_SLICE: Duration = Duration::from_millis(25);

/// Per-turn options for [`Isolate::eval_repl`].
#[derive(Debug, Clone, Copy, Default)]
pub struct ReplEvalOptions {
    /// Pass `{ colors: true }` to `util.inspect` (enabled on TTY, disabled on piped stdin).
    pub colors: bool,
}

/// Outcome of one interactive REPL turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplTurn {
    /// Formatted inspection string of the completion value (always present, including `"undefined"`).
    Value(String),
    /// Formatted runtime or syntax error; the isolate remains alive for the next turn.
    Error(String),
    /// Recoverable EOF syntax error; caller should prompt `... ` for more input.
    Incomplete,
    /// User code called `process.exit(code)` (the isolate has been finalized).
    Exit(i32),
}

enum Settled {
    Pending,
    Fulfilled(js::Persistent<js::Value<'static>>),
    Rejected(js::Persistent<js::Value<'static>>),
}

enum SyncEval {
    Promise(Rc<RefCell<Settled>>),
    Incomplete,
    Error(String),
    Exit,
    Interrupted,
}

impl Isolate {
    /// Cooperative cancel token checked by the QuickJS interrupt handler.
    ///
    /// `ln-repl` flips this from a `SIGINT` handler during `eval_repl` so Ctrl-C breaks out of
    /// tight JavaScript loops and unsettled awaits without terminating the REPL process.
    pub fn cancel_token(&self) -> Arc<AtomicBool> {
        self.engine.cancel_token()
    }

    /// Read a file for the REPL `.load` command, enforcing `--permission` (`fs.read`) when
    /// confinement is active (ADR-0011, ADR-0016).
    pub fn read_repl_file(&self, path: &Path) -> Result<String, String> {
        modules::read_class(path, modules::Class::Data, self.modules.permit())
            .map_err(|err| format!("{}: {}", err.code, err.message))
    }

    /// Finalize a REPL session on exit (`.exit`, Ctrl-D, double Ctrl-C, or `process.exit`).
    ///
    /// Emits `process` `'exit'` listeners once and shuts down all isolate resources, returning the
    /// process exit code.
    pub fn shutdown_repl(&mut self) -> i32 {
        if self.finished {
            return self.exit.exit_code.get();
        }
        self.engine.with_ctx(|ctx| clear_repl_globals(&ctx));
        self.finish(None).exit_code
    }

    /// Evaluate one REPL input turn in persistent global scope with top-level `await`.
    pub fn eval_repl(
        &mut self,
        source: &str,
        options: ReplEvalOptions,
    ) -> Result<ReplTurn, Failure> {
        let effective = wrap_object_literal(&self.engine, source);
        let saved_exit_code = self.exit.exit_code.get();

        // Install a fresh dispatcher for this turn's source text while preserving `exit_code`
        // (e.g. a previously assigned `process.exitCode`).
        self.begin("REPL", &effective, 0);
        self.exit.exit_code.set(saved_exit_code);
        self.engine.clear_cancelled();
        self.stop.set(false);

        self.engine.with_ctx(|ctx| ensure_repl_globals(&ctx));

        let started = self.start_repl_eval(&effective, options.colors)?;
        let settled = match started {
            SyncEval::Promise(settled) => settled,
            SyncEval::Incomplete => return Ok(ReplTurn::Incomplete),
            SyncEval::Error(text) => return Ok(ReplTurn::Error(text)),
            SyncEval::Exit => return Ok(ReplTurn::Exit(self.shutdown_repl())),
            SyncEval::Interrupted => {
                self.reset_after_interrupt();
                return Ok(ReplTurn::Error("Interrupted".to_owned()));
            }
        };

        // Drive microtasks and event-loop turns until the eval promise settles, `process.exit`
        // runs, Ctrl-C cancels the turn, or no active handles remain on the event loop.
        loop {
            self.checkpoint_all()?;

            if self.exit.requested.get() {
                drop(settled);
                return Ok(ReplTurn::Exit(self.shutdown_repl()));
            }
            if self.engine.is_cancelled() {
                drop(settled);
                self.reset_after_interrupt();
                return Ok(ReplTurn::Error("Interrupted".to_owned()));
            }
            if let Some(hit) = self.state.budget.take() {
                drop(settled);
                self.reset_after_interrupt();
                return Ok(ReplTurn::Error(format_budget_hit(hit)));
            }
            if !matches!(*settled.borrow(), Settled::Pending) {
                break;
            }
            // If an unrelated background callback threw an uncaught error during an await,
            // `Dispatcher::report_fatal` already printed it; keep the REPL alive.
            if self.state.fatal.replace(false) {
                self.stop.set(false);
                self.sched.clear_stop();
                self.exit.exit_code.set(saved_exit_code);
            }

            let turn = self.driver.borrow_mut().next(Instant::now());
            match turn {
                Turn::Timer(id) => {
                    let fire = self.driver.borrow_mut().fire_timer(id, Instant::now());
                    if let Some(fire) = fire {
                        let engine = self.engine.clone();
                        let exit = self.exit.clone();
                        let bridge = self.bridge.clone();
                        self.sched
                            .run_macrotask("setTimeout", Origin::Timer, move |s| {
                                run_callback(
                                    &engine,
                                    &exit,
                                    &bridge,
                                    fire.payload,
                                    fire.id.0,
                                    KIND_TIMER,
                                    s,
                                )
                            });
                    }
                }
                Turn::Immediate(id) => {
                    let payload = self.driver.borrow_mut().fire_immediate(id);
                    if let Some(payload) = payload {
                        let engine = self.engine.clone();
                        let exit = self.exit.clone();
                        let bridge = self.bridge.clone();
                        self.sched
                            .run_macrotask("setImmediate", Origin::Immediate, move |s| {
                                run_callback(
                                    &engine,
                                    &exit,
                                    &bridge,
                                    payload,
                                    id.0,
                                    KIND_IMMEDIATE,
                                    s,
                                )
                            });
                    }
                }
                Turn::Completion(id) => {
                    self.handle_completion(id)?;
                }
                Turn::BeforeExit | Turn::Exit => {
                    // Nothing left on the event loop can settle the eval promise (e.g.
                    // `await new Promise(() => {})`). Return without firing `exit` listeners.
                    break;
                }
                Turn::Wait(timeout) => {
                    let slice = Some(match timeout {
                        Some(t) => t.min(REPL_WAIT_SLICE),
                        None => REPL_WAIT_SLICE,
                    });
                    let mut sources = self.loop_sources.begin_wait();
                    let completions = self.reactor.wait(slice, &mut sources);
                    self.loop_sources.end_wait(sources);
                    for completion in completions {
                        self.driver.borrow_mut().push_completion(completion);
                    }
                }
            }
        }

        // Recover if a late background callback marked `fatal` on the same tick the promise settled.
        if self.state.fatal.replace(false) {
            self.stop.set(false);
            self.sched.clear_stop();
            self.exit.exit_code.set(saved_exit_code);
        }

        let outcome = std::mem::replace(&mut *settled.borrow_mut(), Settled::Pending);
        match outcome {
            Settled::Fulfilled(persistent) => {
                let text = self.engine.with_ctx(|ctx| {
                    let wrapper = persistent
                        .restore(&ctx)
                        .unwrap_or_else(|_| js::Value::new_undefined(ctx.clone()));
                    // QuickJS-NG wraps the completion of `JS_EVAL_FLAG_ASYNC` in `{ value }`.
                    let value = wrapper
                        .as_object()
                        .and_then(|obj| obj.get::<_, js::Value>("value").ok())
                        .unwrap_or(wrapper);
                    update_repl_global(&ctx, "_", value.clone());
                    inspect_repl_value(&ctx, value, options.colors)
                });
                Ok(ReplTurn::Value(text))
            }
            Settled::Rejected(persistent) => {
                let text = self.engine.with_ctx(|ctx| {
                    let reason = persistent
                        .restore(&ctx)
                        .unwrap_or_else(|_| js::Value::new_undefined(ctx.clone()));
                    update_repl_global(&ctx, "_error", reason.clone());
                    let caught = ln_engine::caught_from_value(&ctx, reason.clone());
                    format_repl_error(&ctx, &reason, &caught, options.colors)
                });
                Ok(ReplTurn::Error(text))
            }
            Settled::Pending => Ok(ReplTurn::Value("undefined".to_owned())),
        }
    }

    fn start_repl_eval(&self, source: &str, colors: bool) -> Result<SyncEval, Failure> {
        self.engine
            .with_ctx(|ctx| match ln_engine::eval_repl_raw(&ctx, source, "REPL") {
                Ok(promise_val) => {
                    if self.exit.requested.get() {
                        return Ok(SyncEval::Exit);
                    }
                    if self.engine.is_cancelled() {
                        return Ok(SyncEval::Interrupted);
                    }

                    let settled = Rc::new(RefCell::new(Settled::Pending));
                    let attach = attach_repl_handlers(&ctx, &promise_val, settled.clone());

                    if let Err(err) = attach {
                        let caught = ln_engine::caught_from_js_error(&ctx, err);
                        return Ok(SyncEval::Error(format!("Uncaught {}", caught.body())));
                    }

                    Ok(SyncEval::Promise(settled))
                }
                Err(js::Error::Exception) => {
                    let exc = ctx.catch();
                    if self.exit.requested.get() {
                        return Ok(SyncEval::Exit);
                    }
                    if self.engine.is_cancelled() {
                        return Ok(SyncEval::Interrupted);
                    }
                    let caught = ln_engine::caught_from_value(&ctx, exc.clone());
                    if is_recoverable_incomplete(source, &caught) {
                        return Ok(SyncEval::Incomplete);
                    }
                    update_repl_global(&ctx, "_error", exc.clone());
                    Ok(SyncEval::Error(format_repl_error(
                        &ctx, &exc, &caught, colors,
                    )))
                }
                Err(other) => {
                    if self.exit.requested.get() {
                        return Ok(SyncEval::Exit);
                    }
                    if self.engine.is_cancelled() {
                        return Ok(SyncEval::Interrupted);
                    }
                    let caught = ln_engine::caught_from_js_error(&ctx, other);
                    if is_recoverable_incomplete(source, &caught) {
                        return Ok(SyncEval::Incomplete);
                    }
                    Ok(SyncEval::Error(format!("Uncaught {}", caught.body())))
                }
            })
    }

    fn reset_after_interrupt(&mut self) {
        self.engine.clear_cancelled();
        self.sched.shutdown();
        self.sched.clear_stop();
        self.stop.set(false);
        self.state.fatal.set(false);
        self.state.fatal_error.replace(None);
        self.state.budget.set(None);
        self.bridge.borrow_mut().ticks.clear();
        self.bridge.borrow_mut().rejections.clear();
    }
}

fn attach_repl_handlers<'js>(
    ctx: &js::Ctx<'js>,
    promise_val: &js::Value<'js>,
    settled: Rc<RefCell<Settled>>,
) -> js::Result<()> {
    let on_ok_state = settled.clone();
    let on_err_state = settled;
    let on_fulfill = js::Function::new(
        ctx.clone(),
        move |ctx: js::Ctx<'js>, val: js::Value<'js>| -> js::Result<()> {
            *on_ok_state.borrow_mut() = Settled::Fulfilled(js::Persistent::save(&ctx, val));
            Ok(())
        },
    )?;
    let on_reject = js::Function::new(
        ctx.clone(),
        move |ctx: js::Ctx<'js>, reason: js::Value<'js>| -> js::Result<()> {
            *on_err_state.borrow_mut() = Settled::Rejected(js::Persistent::save(&ctx, reason));
            Ok(())
        },
    )?;
    let promise_obj = promise_val.as_object().ok_or(js::Error::Unknown)?;
    let then_fn: js::Function = promise_obj.get("then")?;
    let _: js::Value = then_fn.call((
        js::function::This(promise_val.clone()),
        on_fulfill,
        on_reject,
    ))?;
    Ok(())
}

/// If `source` looks like a top-level object literal (`{ a: 1 }`), test-compile `({ a: 1 })` so it
/// evaluates as an expression rather than a labeled block. Falls back to `source` for real block
/// statements like `{ let x = 2; x * 3 }`.
fn wrap_object_literal(engine: &ln_engine::Engine, source: &str) -> String {
    let trimmed = source.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        let wrapped = format!("({trimmed})");
        if engine.check_repl_syntax(&wrapped, "REPL").is_ok() {
            return wrapped;
        }
    }
    source.to_owned()
}

/// QuickJS reports `"unexpected end of string"` for both template literals (which CAN continue
/// across newlines) and single/double-quoted strings (which CANNOT unless ending with `\`).
fn is_recoverable_incomplete(source: &str, caught: &CaughtError) -> bool {
    if !ln_engine::is_incomplete_syntax_error(source, caught) {
        return false;
    }
    if caught.message == "unexpected end of string" && ends_in_unclosed_single_line_quote(source) {
        return false;
    }
    true
}

/// True when `source` ends inside a single- or double-quoted string without a trailing `\` line
/// continuation.
fn ends_in_unclosed_single_line_quote(source: &str) -> bool {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum State {
        Normal,
        SingleQuote,
        DoubleQuote,
        Template,
        LineComment,
        BlockComment,
    }
    let mut state = State::Normal;
    let mut escaped = false;
    let chars: Vec<char> = source.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();
        match state {
            State::Normal => {
                if ch == '/' && next == Some('/') {
                    state = State::LineComment;
                    i += 2;
                    continue;
                }
                if ch == '/' && next == Some('*') {
                    state = State::BlockComment;
                    i += 2;
                    continue;
                }
                match ch {
                    '\'' => {
                        state = State::SingleQuote;
                        escaped = false;
                    }
                    '"' => {
                        state = State::DoubleQuote;
                        escaped = false;
                    }
                    '`' => {
                        state = State::Template;
                        escaped = false;
                    }
                    _ => {}
                }
            }
            State::SingleQuote => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '\'' || ch == '\n' {
                    state = State::Normal;
                }
            }
            State::DoubleQuote => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' || ch == '\n' {
                    state = State::Normal;
                }
            }
            State::Template => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '`' {
                    state = State::Normal;
                }
            }
            State::LineComment => {
                if ch == '\n' {
                    state = State::Normal;
                }
            }
            State::BlockComment => {
                if ch == '*' && next == Some('/') {
                    state = State::Normal;
                    i += 2;
                    continue;
                }
            }
        }
        i += 1;
    }
    matches!(state, State::SingleQuote | State::DoubleQuote) && !escaped
}

/// Raw object-pointer identity of our managed `_` and `_error` getters for one live isolate.
///
/// Storing only raw pointer addresses (no `js::Persistent` handles) avoids GC reference cycles
/// while letting `update_repl_global` detect whether user code assigned `_`/`_error` (triggering
/// our setter, which replaces the accessor with a plain data property), deleted it, or installed
/// a custom descriptor — matching Node.js REPL semantics without adding any property to
/// `globalThis`.
#[derive(Default, Clone, Copy)]
struct ManagedReplGlobals {
    underscore: Option<usize>,
    error: Option<usize>,
}

thread_local! {
    static MANAGED_REPL_GLOBALS: RefCell<HashMap<(usize, usize), ManagedReplGlobals>> =
        RefCell::new(HashMap::new());
}

fn repl_global_key(ctx: &js::Ctx<'_>) -> (usize, usize) {
    let ctx_ptr = ctx.as_raw().as_ptr() as usize;
    // SAFETY: `ctx.globals()` is a live JS object; extracting its pointer identity only reads the
    // tagged value union.
    let global_ptr = unsafe { js::qjs::JS_VALUE_GET_PTR(ctx.globals().as_raw()) } as usize;
    (ctx_ptr, global_ptr)
}

fn clear_repl_globals(ctx: &js::Ctx<'_>) {
    let key = repl_global_key(ctx);
    MANAGED_REPL_GLOBALS.with(|map| {
        map.borrow_mut().remove(&key);
    });
}

fn ensure_repl_globals(ctx: &js::Ctx<'_>) {
    let key = repl_global_key(ctx);
    let already_initialized = MANAGED_REPL_GLOBALS.with(|map| map.borrow().contains_key(&key));
    if already_initialized {
        return;
    }
    let globals = ctx.globals();
    let mut state = ManagedReplGlobals::default();
    if !globals.contains_key("_").unwrap_or(true) {
        if let Ok(ptr) = define_repl_global(ctx, "_", js::Value::new_undefined(ctx.clone())) {
            state.underscore = Some(ptr);
        }
    }
    if !globals.contains_key("_error").unwrap_or(true) {
        if let Ok(ptr) = define_repl_global(ctx, "_error", js::Value::new_undefined(ctx.clone())) {
            state.error = Some(ptr);
        }
    }
    MANAGED_REPL_GLOBALS.with(|map| {
        map.borrow_mut().insert(key, state);
    });
}

/// Install a managed non-enumerable, configurable accessor on `globalThis[name]`.
///
/// Reading returns `value`; any user assignment invokes `set`, which converts the property into a
/// normal writable data property so subsequent REPL turns stop overwriting it.
fn define_repl_global<'js>(
    ctx: &js::Ctx<'js>,
    name: &str,
    value: js::Value<'js>,
) -> js::Result<usize> {
    const INSTALLER: &str = "(function(target, name, value) {\
        function get() { return value; }\
        function set(next) {\
            Object.defineProperty(target, name, {\
                value: next,\
                writable: true,\
                enumerable: false,\
                configurable: true,\
            });\
        }\
        Object.defineProperty(target, name, {\
            get,\
            set,\
            enumerable: false,\
            configurable: true,\
        });\
        return get;\
    })";
    let installer: js::Function = ctx.eval(INSTALLER)?;
    let getter: js::Value = installer.call((ctx.globals(), name, value))?;
    // SAFETY: `getter` is a freshly created JS function object.
    Ok(unsafe { js::qjs::JS_VALUE_GET_PTR(getter.as_raw()) } as usize)
}

fn update_repl_global<'js>(ctx: &js::Ctx<'js>, name: &str, value: js::Value<'js>) {
    let key = repl_global_key(ctx);
    let expected = MANAGED_REPL_GLOBALS.with(|map| {
        let borrowed = map.borrow();
        let entry = borrowed.get(&key)?;
        match name {
            "_" => entry.underscore,
            "_error" => entry.error,
            _ => None,
        }
    });
    let Some(expected_ptr) = expected else {
        return;
    };

    let res: js::Result<Option<usize>> = (|| {
        let object_ctor: js::Object = ctx.globals().get("Object")?;
        let get_desc: js::Function = object_ctor.get("getOwnPropertyDescriptor")?;
        let desc: js::Value = get_desc.call((ctx.globals(), name))?;
        let Some(obj) = desc.as_object() else {
            return Ok(None);
        };
        let get_val: js::Value = obj.get("get")?;
        if !get_val.is_object() {
            return Ok(None);
        }
        // SAFETY: `get_val` is confirmed to be a JS object (function).
        let current_ptr = unsafe { js::qjs::JS_VALUE_GET_PTR(get_val.as_raw()) } as usize;
        if current_ptr != expected_ptr {
            return Ok(None);
        }
        define_repl_global(ctx, name, value).map(Some)
    })();

    match res {
        Ok(new_ptr) => {
            MANAGED_REPL_GLOBALS.with(|map| {
                if let Some(entry) = map.borrow_mut().get_mut(&key) {
                    match name {
                        "_" => entry.underscore = new_ptr,
                        "_error" => entry.error = new_ptr,
                        _ => {}
                    }
                }
            });
        }
        Err(_) => {
            let _ = ctx.catch();
        }
    }
}

fn inspect_repl_value<'js>(ctx: &js::Ctx<'js>, value: js::Value<'js>, colors: bool) -> String {
    let formatted: js::Result<String> = (|| {
        let builtin: js::Function = ctx.globals().get("__ln_builtin_exports")?;
        let util: js::Object = builtin.call(("util",))?;
        let inspect: js::Function = util.get("inspect")?;
        let opts = js::Object::new(ctx.clone())?;
        opts.set("colors", colors)?;
        let text: js::String = inspect.call((value.clone(), opts))?;
        text.to_string()
    })();
    match formatted {
        Ok(text) => text,
        Err(_) => {
            let _ = ctx.catch();
            if value.is_undefined() {
                "undefined".to_owned()
            } else {
                "<unprintable>".to_owned()
            }
        }
    }
}

fn format_repl_error<'js>(
    ctx: &js::Ctx<'js>,
    reason: &js::Value<'js>,
    caught: &CaughtError,
    colors: bool,
) -> String {
    if caught.display == ln_engine::OUT_OF_MEMORY_MESSAGE {
        return caught.display.clone();
    }
    if caught.is_error {
        format!("Uncaught {}", caught.body())
    } else {
        format!(
            "Uncaught {}",
            inspect_repl_value(ctx, reason.clone(), colors)
        )
    }
}

fn format_budget_hit(hit: BudgetHit) -> String {
    match hit {
        BudgetHit::Jobs(jobs) => format!("microtask budget exhausted after {jobs} jobs"),
        BudgetHit::Wall => "microtask timeout exceeded".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Config;

    fn repl_isolate() -> Isolate {
        let mut config = Config::new(vec!["onde".to_owned()]);
        config.expose_require = true;
        Isolate::new(config).expect("repl isolate")
    }

    #[test]
    fn persistent_bindings_across_turns() {
        let mut iso = repl_isolate();
        assert_eq!(
            iso.eval_repl("const a = 1", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("undefined".to_owned())
        );
        assert_eq!(
            iso.eval_repl("let b = 2", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("undefined".to_owned())
        );
        assert_eq!(
            iso.eval_repl("var c = 3", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("undefined".to_owned())
        );
        assert_eq!(
            iso.eval_repl(
                "function add(x, y) { return x + y; }",
                ReplEvalOptions::default()
            )
            .unwrap(),
            ReplTurn::Value("undefined".to_owned())
        );
        assert_eq!(
            iso.eval_repl("add(a + b, c)", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("6".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn object_literal_vs_block_statement() {
        let mut iso = repl_isolate();
        assert_eq!(
            iso.eval_repl("{ a: 1, b: 'hi' }", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("{ a: 1, b: 'hi' }".to_owned())
        );
        assert_eq!(
            iso.eval_repl("{ let x = 2; x * 3 }", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("6".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn underscore_and_error_bindings() {
        let mut iso = repl_isolate();
        assert_eq!(
            iso.eval_repl("20 + 22", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("42".to_owned())
        );
        assert_eq!(
            iso.eval_repl("_ * 2", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("84".to_owned())
        );
        let err = iso
            .eval_repl("throw new TypeError('bad')", ReplEvalOptions::default())
            .unwrap();
        match err {
            ReplTurn::Error(msg) => assert!(msg.contains("TypeError: bad"), "got {msg}"),
            other => panic!("expected Error, got {other:?}"),
        }
        assert_eq!(
            iso.eval_repl("_error.message", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("'bad'".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn underscore_and_error_respect_user_assignment() {
        let mut iso = repl_isolate();
        assert_eq!(
            iso.eval_repl("10 + 5", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("15".to_owned())
        );
        assert_eq!(
            iso.eval_repl("_", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("15".to_owned())
        );

        // Explicit user assignment latches `_` off for subsequent turns.
        assert_eq!(
            iso.eval_repl("_ = 999", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("999".to_owned())
        );
        assert_eq!(
            iso.eval_repl("1 + 1", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("2".to_owned())
        );
        assert_eq!(
            iso.eval_repl("_", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("999".to_owned())
        );

        // `_error` still updates independently until user assigns it.
        assert!(matches!(
            iso.eval_repl("throw new Error('first')", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Error(_)
        ));
        assert_eq!(
            iso.eval_repl("_error.message", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("'first'".to_owned())
        );
        assert_eq!(
            iso.eval_repl("_error = 'mine'", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("'mine'".to_owned())
        );
        assert!(matches!(
            iso.eval_repl("throw new Error('second')", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Error(_)
        ));
        assert_eq!(
            iso.eval_repl("_error", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("'mine'".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);

        // Fresh isolate (as after `.clear`) resumes updating `_` and `_error`.
        let mut fresh = repl_isolate();
        assert_eq!(
            fresh
                .eval_repl("3 + 4", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("7".to_owned())
        );
        assert_eq!(
            fresh.eval_repl("_", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("7".to_owned())
        );
        assert_eq!(fresh.shutdown_repl(), 0);
    }

    #[test]
    fn unclosed_single_or_double_quote_errors_immediately() {
        let mut iso = repl_isolate();
        for bad in ["'unclosed", "\"unclosed", "'escaped quote \\'"] {
            let turn = iso.eval_repl(bad, ReplEvalOptions::default()).unwrap();
            assert!(
                matches!(turn, ReplTurn::Error(ref msg) if msg.contains("SyntaxError")),
                "expected immediate SyntaxError for {bad:?}, got {turn:?}"
            );
        }
        // Line continuation with trailing `\` and template literals remain Incomplete.
        for cont in ["'line1 \\", "\"line1 \\", "`template"] {
            assert_eq!(
                iso.eval_repl(cont, ReplEvalOptions::default()).unwrap(),
                ReplTurn::Incomplete,
                "expected Incomplete for {cont:?}"
            );
        }
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn promise_without_await_and_top_level_await() {
        let mut iso = repl_isolate();
        let p = iso
            .eval_repl("Promise.resolve(42)", ReplEvalOptions::default())
            .unwrap();
        match p {
            ReplTurn::Value(text) => assert!(text.contains("Promise"), "got {text}"),
            other => panic!("expected Value, got {other:?}"),
        }
        assert_eq!(
            iso.eval_repl("await Promise.resolve(42)", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Value("42".to_owned())
        );
        assert_eq!(
            iso.eval_repl(
                "const x = await new Promise(r => setTimeout(() => r(99), 15))",
                ReplEvalOptions::default()
            )
            .unwrap(),
            ReplTurn::Value("undefined".to_owned())
        );
        assert_eq!(
            iso.eval_repl("x + 1", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("100".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn rejected_await_recovers_cleanly() {
        let mut iso = repl_isolate();
        let err = iso
            .eval_repl(
                "await Promise.reject(new Error('boom'))",
                ReplEvalOptions::default(),
            )
            .unwrap();
        match err {
            ReplTurn::Error(msg) => assert!(msg.contains("Error: boom"), "got {msg}"),
            other => panic!("expected Error, got {other:?}"),
        }
        assert_eq!(
            iso.eval_repl("1 + 1", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("2".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn incomplete_syntax_returns_incomplete() {
        let mut iso = repl_isolate();
        for snippet in ["function f() {", "1 +", "`hello"] {
            assert_eq!(
                iso.eval_repl(snippet, ReplEvalOptions::default()).unwrap(),
                ReplTurn::Incomplete,
                "expected Incomplete for {snippet:?}"
            );
        }
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn process_exit_and_require_work_in_repl() {
        let mut iso = repl_isolate();
        assert_eq!(
            iso.eval_repl(
                "require('path').basename('/a/b.js')",
                ReplEvalOptions::default()
            )
            .unwrap(),
            ReplTurn::Value("'b.js'".to_owned())
        );
        assert_eq!(
            iso.eval_repl("process.exit(7)", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Exit(7)
        );
    }

    #[test]
    fn cancel_token_interrupts_loop_and_await_and_recovers() {
        let mut iso = repl_isolate();
        let token = iso.cancel_token();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            token.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        assert_eq!(
            iso.eval_repl("while (true) {}", ReplEvalOptions::default())
                .unwrap(),
            ReplTurn::Error("Interrupted".to_owned())
        );
        handle.join().unwrap();

        // Next turn still works after sync loop interrupt.
        assert_eq!(
            iso.eval_repl("2 + 2", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("4".to_owned())
        );

        // Also interrupt a long top-level await timer and verify recovery.
        let token = iso.cancel_token();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            token.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        assert_eq!(
            iso.eval_repl(
                "await new Promise(r => setTimeout(r, 10000))",
                ReplEvalOptions::default()
            )
            .unwrap(),
            ReplTurn::Error("Interrupted".to_owned())
        );
        handle.join().unwrap();

        assert_eq!(
            iso.eval_repl("3 * 3", ReplEvalOptions::default()).unwrap(),
            ReplTurn::Value("9".to_owned())
        );
        assert_eq!(iso.shutdown_repl(), 0);
    }

    #[test]
    fn read_repl_file_enforces_permission_policy() {
        let mut config = Config::new(vec!["onde".to_owned()]);
        config.inheritable.permissions = Some(ln_perm::Policy::deny_all());
        let iso = Isolate::new(config).expect("confined isolate");
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let err = iso
            .read_repl_file(&manifest)
            .expect_err("confined isolate must block ungranted .load");
        assert!(err.contains("ERR_ACCESS_DENIED"), "got: {err}");
    }
}
