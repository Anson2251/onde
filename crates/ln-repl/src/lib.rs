//! Interactive REPL for `onde` (ADR-0016).
//!
//! `ln-repl` is linked exclusively into `ln-cli` (never `ln-embed` / `ondec`), carries zero
//! third-party dependencies beyond `libc` on Unix, and drives `ln-runtime::Isolate::eval_repl`.

use std::path::Path;

use ln_runtime::{Config, Isolate, ReplEvalOptions, ReplTurn};

mod commands;
mod editor;
mod input;
mod tty;

use commands::{parse_command, Command, HELP_TEXT};
use editor::{Editor, ReadEvent};
use input::needs_more_input;

/// Runtime presentation options for a REPL session.
#[derive(Debug, Clone)]
pub struct ReplOptions {
    /// True when stdin is an interactive TTY (enables raw-mode editing, welcome banner, and
    /// `> ` / `... ` prompts). False for piped `onde -i`, keeping stdout clean and scriptable.
    pub interactive_tty: bool,
    /// Enable ANSI colors in `util.inspect` output (true on stdout TTY unless `NO_COLOR` is set).
    pub colors: bool,
    /// Version string printed in the welcome banner (e.g. `env!("CARGO_PKG_VERSION")`).
    pub version: String,
}

impl ReplOptions {
    /// Detect terminal capabilities from stdin/stdout and `NO_COLOR`.
    pub fn detect(version: impl Into<String>) -> Self {
        let interactive_tty = tty::stdin_is_tty();
        let no_color = std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty());
        let colors = interactive_tty && tty::stdout_is_tty() && !no_color;
        Self {
            interactive_tty,
            colors,
            version: version.into(),
        }
    }
}

/// Run an interactive (or piped `-i`) REPL session until `.exit`, Ctrl-D, double Ctrl-C, or
/// `process.exit(code)`, returning the process exit code.
pub fn run(config: Config, options: ReplOptions) -> i32 {
    let mut isolate = match Isolate::new(config.clone()) {
        Ok(iso) => iso,
        Err(err) => {
            eprintln!("onde: {err}");
            return 1;
        }
    };

    if options.interactive_tty {
        println!(
            "Welcome to onde v{}.\nType \".help\" for more information.",
            options.version
        );
    }

    let eval_opts = ReplEvalOptions {
        colors: options.colors,
    };
    let mut editor = Editor::new(options.interactive_tty);
    let mut buffer = String::new();
    let mut consecutive_ctrl_c: u8 = 0;

    loop {
        let prompt = if buffer.is_empty() { "> " } else { "... " };
        let event = match editor.read_line(prompt) {
            Ok(ev) => ev,
            Err(err) => {
                eprintln!("onde: repl input error: {err}");
                let code = isolate.shutdown_repl();
                return if code == 0 { 1 } else { code };
            }
        };

        match event {
            ReadEvent::Eof => {
                return isolate.shutdown_repl();
            }
            ReadEvent::Interrupt => {
                if !buffer.is_empty() {
                    buffer.clear();
                    consecutive_ctrl_c = 0;
                    continue;
                }
                consecutive_ctrl_c = consecutive_ctrl_c.saturating_add(1);
                if consecutive_ctrl_c >= 2 {
                    return isolate.shutdown_repl();
                }
                if options.interactive_tty {
                    println!("(To exit, press Ctrl+C again or Ctrl+D or type .exit)");
                }
            }
            ReadEvent::Line(line) => {
                consecutive_ctrl_c = 0;

                if buffer.is_empty() {
                    if let Some(cmd) = parse_command(&line) {
                        match cmd {
                            Command::Help => {
                                println!("{HELP_TEXT}");
                            }
                            Command::Exit => {
                                return isolate.shutdown_repl();
                            }
                            Command::Break => {}
                            Command::Clear => {
                                let _ = isolate.shutdown_repl();
                                match Isolate::new(config.clone()) {
                                    Ok(fresh) => {
                                        isolate = fresh;
                                    }
                                    Err(err) => {
                                        eprintln!("onde: {err}");
                                        return 1;
                                    }
                                }
                            }
                            Command::Load(path) => {
                                if path.is_empty() {
                                    eprintln!("Usage: .load <file>");
                                    continue;
                                }
                                match isolate.read_repl_file(Path::new(&path)) {
                                    Ok(source) => {
                                        editor.push_history(line);
                                        if let Some(exit_code) = eval_and_print(
                                            &mut isolate,
                                            &source,
                                            eval_opts,
                                            options.interactive_tty,
                                        ) {
                                            return exit_code;
                                        }
                                    }
                                    Err(err) => {
                                        eprintln!("Failed to load: {path} ({err})");
                                    }
                                }
                            }
                            Command::Unknown(name) => {
                                eprintln!("Invalid REPL keyword: {name}");
                            }
                        }
                        continue;
                    }

                    if line.trim().is_empty() {
                        continue;
                    }
                } else {
                    // Mid-multiline: only `.break` and `.exit` are recognized so chained method
                    // calls like `[1, 2]\n  .map(x => x * 2)` remain valid JavaScript.
                    match parse_command(&line) {
                        Some(Command::Break) => {
                            buffer.clear();
                            continue;
                        }
                        Some(Command::Exit) => {
                            return isolate.shutdown_repl();
                        }
                        _ => {}
                    }
                }

                if !buffer.is_empty() {
                    buffer.push('\n');
                }
                buffer.push_str(&line);

                if needs_more_input(&buffer) {
                    continue;
                }

                let turn = eval_with_sigint(&mut isolate, &buffer, eval_opts);
                match turn {
                    Ok(ReplTurn::Incomplete) => {
                        // QuickJS reported a recoverable EOF syntax error (e.g. `1 +`); keep
                        // accumulating on the `... ` continuation prompt.
                    }
                    Ok(ReplTurn::Value(text)) => {
                        editor.push_history(std::mem::take(&mut buffer));
                        println!("{text}");
                    }
                    Ok(ReplTurn::Error(text)) => {
                        editor.push_history(std::mem::take(&mut buffer));
                        if options.interactive_tty {
                            println!("{text}");
                        } else {
                            eprintln!("{text}");
                        }
                    }
                    Ok(ReplTurn::Exit(code)) => {
                        return code;
                    }
                    Err(failure) => {
                        eprintln!("onde: {failure}");
                        return 1;
                    }
                }
            }
        }
    }
}

fn eval_and_print(
    isolate: &mut Isolate,
    source: &str,
    eval_opts: ReplEvalOptions,
    interactive_tty: bool,
) -> Option<i32> {
    match eval_with_sigint(isolate, source, eval_opts) {
        Ok(ReplTurn::Value(text)) => {
            println!("{text}");
            None
        }
        Ok(ReplTurn::Error(text)) => {
            if interactive_tty {
                println!("{text}");
            } else {
                eprintln!("{text}");
            }
            None
        }
        Ok(ReplTurn::Incomplete) => {
            let msg = "Uncaught SyntaxError: Unexpected end of input";
            if interactive_tty {
                println!("{msg}");
            } else {
                eprintln!("{msg}");
            }
            None
        }
        Ok(ReplTurn::Exit(code)) => Some(code),
        Err(failure) => {
            eprintln!("onde: {failure}");
            Some(1)
        }
    }
}

fn eval_with_sigint(
    isolate: &mut Isolate,
    source: &str,
    eval_opts: ReplEvalOptions,
) -> Result<ReplTurn, ln_runtime::Failure> {
    let _guard = sigint::Guard::install(isolate.cancel_token());
    isolate.eval_repl(source, eval_opts)
}

#[cfg(unix)]
mod sigint {
    use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
    use std::sync::Arc;

    /// Pointer to the active isolate's cancel flag for the duration of a single `eval_repl` call.
    static ACTIVE_CANCEL: AtomicPtr<AtomicBool> = AtomicPtr::new(std::ptr::null_mut());

    extern "C" fn handle_sigint(_sig: libc::c_int) {
        let ptr = ACTIVE_CANCEL.load(Ordering::SeqCst);
        if !ptr.is_null() {
            // SAFETY: `Guard` keeps the `Arc<AtomicBool>` alive until after `sigaction` restores
            // the prior disposition and clears `ACTIVE_CANCEL` back to null. `AtomicBool::store`
            // is lock-free and async-signal-safe.
            unsafe {
                (*ptr).store(true, Ordering::SeqCst);
            }
        }
    }

    pub struct Guard {
        _token: Arc<AtomicBool>,
        prev: libc::sigaction,
        installed: bool,
    }

    impl Guard {
        pub fn install(token: Arc<AtomicBool>) -> Self {
            let ptr = Arc::as_ptr(&token) as *mut AtomicBool;
            ACTIVE_CANCEL.store(ptr, Ordering::SeqCst);

            // SAFETY: zeroing `sigaction` produces a valid layout before setting `sa_sigaction`.
            let mut sa: libc::sigaction = unsafe { std::mem::zeroed() };
            sa.sa_sigaction = handle_sigint as *const () as usize;
            sa.sa_flags = 0;
            // SAFETY: valid pointer to `sa.sa_mask`.
            unsafe { libc::sigemptyset(&mut sa.sa_mask) };

            let mut prev: libc::sigaction = unsafe { std::mem::zeroed() };
            // SAFETY: `handle_sigint` is async-signal-safe and `prev` is a valid out-pointer.
            let installed = unsafe { libc::sigaction(libc::SIGINT, &sa, &mut prev) == 0 };
            if !installed {
                ACTIVE_CANCEL.store(std::ptr::null_mut(), Ordering::SeqCst);
            }

            Self {
                _token: token,
                prev,
                installed,
            }
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            if self.installed {
                // Restore the prior SIGINT handler *before* clearing `ACTIVE_CANCEL` and dropping
                // `_token` so the handler can never observe a freed pointer.
                // SAFETY: `self.prev` was populated by `sigaction` in `install()`.
                unsafe {
                    libc::sigaction(libc::SIGINT, &self.prev, std::ptr::null_mut());
                }
            }
            ACTIVE_CANCEL.store(std::ptr::null_mut(), Ordering::SeqCst);
        }
    }
}

#[cfg(not(unix))]
mod sigint {
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;

    pub struct Guard;

    impl Guard {
        pub fn install(_token: Arc<AtomicBool>) -> Self {
            Self
        }
    }
}
