# REPL implementation plan (`ln-repl`, ADR-0016)

Implements [ADR-0016](../adr/0016-repl.md): a dedicated `crates/ln-repl` crate linked into
`crates/ln-cli` providing a zero-dependency interactive JavaScript REPL with raw-mode line editing,
multiline continuation, dot commands, `_`/`_error`, colored `util.inspect` output, and native
top-level `await`.

## 1. Crate layout & dependency graph

```text
ln-cli ──► ln-repl ──► ln-runtime ──► ln-engine
              │
              └──► libc (cfg(unix), already in workspace)
```

- `ln-embed` and `ondec` do **not** depend on `ln-repl`.
- Zero new third-party crates added to `Cargo.lock`.
- Zero new properties on `globalThis.__ln_host` or `globalThis.__ln_*` (permission inventory in
  `test/perm/cases/inventory.js` stays unchanged).

### Files to create / modify

| File | Role |
| --- | --- |
| `Cargo.toml` | Add `"crates/ln-repl"` to workspace `members` |
| `crates/ln-engine/src/lib.rs` | Add `EvalReplOutcome` + `Engine::eval_repl_async` (and `clear_cancelled` helper for Ctrl-C recovery) |
| `crates/ln-runtime/src/lib.rs` | Add `ReplEvalOptions`, `ReplTurn`, `Isolate::eval_repl`, `Isolate::shutdown_repl`, `Isolate::cancel_token` |
| `crates/ln-repl/Cargo.toml` | New crate manifest (`ln-runtime`, Unix `libc`) |
| `crates/ln-repl/src/lib.rs` | Public `ReplOptions` + `run(config, options) -> i32` session loop, banner, `_`/exit handling, `SIGINT` guard |
| `crates/ln-repl/src/tty.rs` | Unix `termios` RAII raw-mode guard + terminal size / `is_tty` helpers; non-Unix stub |
| `crates/ln-repl/src/editor.rs` | Zero-dep UTF-8 line editor (keys, cursor rendering, in-memory history) + non-TTY `BufRead` reader |
| `crates/ln-repl/src/input.rs` | JS lexical completeness checker + multiline buffer state machine |
| `crates/ln-repl/src/commands.rs` | Dot-command parser & dispatcher (`.help`, `.exit`, `.clear`, `.break`, `.load`) |
| `crates/ln-cli/Cargo.toml` | Link `ln-repl` |
| `crates/ln-cli/src/main.rs` | Add `-i` / `--interactive`, TTY detection on no-arg `onde`, dispatch to `ln_repl::run` |
| `crates/ln-cli/tests/cli.rs` | End-to-end piped `onde -i` tests (and verify existing `no_arguments_is_a_usage_error` still passes) |

## 2. Work packages

### WP1 — Engine & Runtime REPL evaluation seam (`ln-engine`, `ln-runtime`)

1. **`ln-engine` (`crates/ln-engine/src/lib.rs`):**
   - Add `pub fn eval_repl_raw<'js>(&self, ctx: &Ctx<'js>, source: &str, filename: &str) -> Result<js::Value<'js>, CaughtError>` (or `eval_repl_async` returning a rooted/persistent handle inside `with_ctx`) using:
     ```rust
     let mut options = js::context::EvalOptions::default();
     options.global = true;
     options.strict = false;
     options.promise = true;
     options.filename = Some(filename.to_owned());
     ```
   - Add `pub fn clear_cancelled(&self)` to reset `self.cancelled` and `self.interrupted` after a
     Ctrl-C interruption so the isolate stays usable on the next prompt.
   - Add a helper `is_incomplete_syntax_error(error: &CaughtError) -> bool` matching QuickJS-NG's
     recoverable EOF parse messages (`unexpected end of input`, `unterminated string`,
     `unterminated template`, `unterminated comment`, `unterminated regexp`, `expecting '}'`,
     `expecting ')'`, `expecting ']'` at EOF — verified against QuickJS-NG's exact error strings in
     `vendor/rquickjs-sys/quickjs/quickjs.c`).

2. **`ln-runtime` (`crates/ln-runtime/src/lib.rs`):**
   - Public types:
     ```rust
     #[derive(Debug, Clone, Copy, Default)]
     pub struct ReplEvalOptions {
         pub colors: bool,
     }

     #[derive(Debug, Clone, PartialEq, Eq)]
     pub enum ReplTurn {
         /// Formatted inspection string of the completion value (always present, including `"undefined"`).
         Value(String),
         /// Formatted runtime or syntax error; isolate remains alive for the next turn.
         Error(String),
         /// Recoverable EOF syntax error; caller should prompt `... ` for more input.
         Incomplete,
         /// User code called `process.exit(code)` or hit a fatal condition.
         Exit(i32),
     }
     ```
   - Implement `Isolate::eval_repl(&mut self, source: &str, options: ReplEvalOptions) -> Result<ReplTurn, Failure>`:
     - On first call, initialize REPL-scoped state once on `globalThis` (non-enumerable internal
       slot or closure in Rust) to track whether the user overwrote `_` / `_error` (matching Node:
       assigning `_ = 1` prints nothing special or disables auto-overwrite cleanly — keep simple:
       define configurable writable `_` and `_error` properties initialized to `undefined`, updated
       after each turn unless the user redefined them via `Object.defineProperty`).
     - Object-literal wrapping: if `source.trim()` starts with `{` and ends with `}`, test-compile
       `({ ... })` first; if it parses cleanly, evaluate the parenthesized form, otherwise evaluate
       the raw `source`.
     - Evaluate with `JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_ASYNC` (`filename = "REPL"`).
     - If evaluation throws synchronously:
       - If `is_incomplete_syntax_error(&err)` → return `Ok(ReplTurn::Incomplete)`.
       - Otherwise record `_error` (when it's a runtime/syntax error object), format via
         `render_repl_error` (or `util.inspect`), and return `Ok(ReplTurn::Error(...))`.
     - Attach `.then(onFulfill, onReject)` to the returned QuickJS eval Promise capturing the
       settled state (`Pending` / `Fulfilled(js::Persistent<Value>)` / `Rejected(CaughtError)`).
       Attaching handlers also marks the eval promise handled so rejected top-level awaits print
       cleanly as REPL errors instead of triggering fatal `unhandledRejection`.
     - Pump microtasks and event-loop turns (`run_repl_turn`) until:
       - the eval promise settles AND the loop has no pending work keeping the turn active (note:
         if `Turn::BeforeExit` / `Turn::Exit` is reached, stop the turn **without** emitting `exit`
         or calling `self.finish()`), OR
       - `self.exit.requested.get()` (user called `process.exit(code)`) → finalize and return
         `ReplTurn::Exit(code)`, OR
       - `self.engine.is_cancelled()` (Ctrl-C) → clear cancel token, reset pending turn state, and
         return `ReplTurn::Error("Interrupted".into())`.
     - On fulfillment: extract `result.value` from QuickJS's `{ value }` wrapper object, update
       `globalThis._`, format via `require("util").inspect(val, { colors: options.colors })`, and
       return `Ok(ReplTurn::Value(formatted))`.
     - On rejection: update `globalThis._error`, format error stack/message, and return
       `Ok(ReplTurn::Error(formatted))`.
   - Implement `Isolate::shutdown_repl(&mut self) -> i32`: emits `exit` and runs `finish()` once on
     REPL exit, returning `exit_code`.
   - Implement `Isolate::cancel_token(&self) -> Arc<AtomicBool>` so `ln-repl` can hook `SIGINT`
     during evaluation without needing direct `ln-engine` access.

   **Unit tests (in `ln-runtime`):**
   - `const a = 1` followed by `a + 2` → `"3"`.
   - `{ a: 1 }` → `"{ a: 1 }"`; `{ let x = 2; x * 3 }` → `"6"`.
   - `_` holds previous value; `_error` holds previous thrown error.
   - `Promise.resolve(42)` → `"Promise { 42 }"`; `await Promise.resolve(42)` → `"42"`.
   - `const x = await Promise.resolve(99)` followed by `x + 1` → `"100"`.
   - `await Promise.reject(new Error("boom"))` → `ReplTurn::Error`, isolate stays alive for next turn.
   - Incomplete syntax (`function f() {`, `1 +`, `` `hello ``) → `ReplTurn::Incomplete`.
   - `process.exit(7)` → `ReplTurn::Exit(7)`.
   - `require("path").basename("/a/b.js")` works in REPL scope.

### WP2 — Terminal raw mode & line editor (`crates/ln-repl/src/{tty,editor}.rs`)

1. **`tty.rs`:**
   - `pub fn stdin_is_tty() -> bool` / `pub fn stdout_is_tty() -> bool` using `std::io::IsTerminal`.
   - `#[cfg(unix)] pub struct RawModeGuard { fd: libc::c_int, saved: libc::termios }` that enters
     raw mode (`cfmakeraw` or explicit `ICANON | ECHO | ISIG | IEXTEN` + `IXON | ICRNL`, keeping
     `OPOST` enabled so `\n` still outputs cleanly, or emitting explicit `\r\n`) and restores
     `saved` in `Drop`.
   - Non-Unix fallback stub (no-op guard).

2. **`editor.rs`:**
   - `pub enum ReadEvent { Line(String), Interrupt, Eof }`
   - Pure, testable `LineBuffer` state struct (UTF-8 `Vec<char>` + cursor index) supporting:
     - `insert(char)`, `backspace()`, `delete()`, `move_left()`, `move_right()`, `move_home()`,
       `move_end()`, `kill_to_end()` (Ctrl-K), `kill_to_start()` (Ctrl-U), `kill_prev_word()`
       (Ctrl-W), `clear()`, `set(&str)`.
   - In-memory `History` ring/vec (dedup consecutive identical entries, preserves draft line while
     browsing Up/Down).
   - `Editor::read_line(&mut self, prompt: &str) -> io::Result<ReadEvent>`:
     - TTY path: enters `RawModeGuard` strictly for the duration of `read_line` (drops before
       returning, so terminal is always in cooked mode during JS execution!), parses ANSI CSI
       escape sequences (`\x1b[A/B/C/D/H/F`, `\x1b[3~`, `\x1b[1~`, `\x1b[4~`, `\x1bOH`, `\x1bOF`),
       re-renders line using `\r<prompt><buf>\x1b[K` + cursor positioning.
     - Non-TTY path: reads via `BufRead::read_line`, strips trailing `\r?\n`, returns `Eof` on
       0 bytes, with no banner, prompts, or ANSI color codes so piped `onde -i` output stays clean.

   **Unit tests (in `ln-repl`):**
   - `LineBuffer` UTF-8 insertion/deletion, cursor clamping, Ctrl-A/E/K/U/W.
   - `History` navigation, draft restoration, consecutive-duplicate suppression.
   - Escape sequence parser fed from an in-memory `Cursor<&[u8]>` covering arrows, Home/End, Delete,
     Ctrl-C, Ctrl-D on empty vs non-empty line, and multi-byte UTF-8 characters.

### WP3 — Multiline scanner, dot commands, & REPL loop (`crates/ln-repl/src/{input,commands,lib}.rs`)

1. **`input.rs`:**
   - `needs_more_input(source: &str) -> bool`: lightweight JS tokenizer tracking single/double
     quotes, template literals (including `${ ... }` nesting), `//` and `/* ... */` comments, and
     `()`, `[]`, `{}` balance. Returns `true` if any delimiter/string/comment is still open.
   - Combined with `ReplTurn::Incomplete` from QuickJS (catches trailing operators like `1 +` or
     `if (true)` without a body).

2. **`commands.rs`:**
   - `pub enum Command { Help, Exit, Clear, Break, Load(String), Unknown(String) }`
   - `parse_command(line: &str) -> Option<Command>`: triggers when trimmed line starts with `.` and
     is not a numeric literal (e.g. `.5` is JS, not a dot command!).
   - `.help` text lists `.break`, `.clear`, `.exit`, `.help`, `.load` and keybindings.
   - `.load <file>`: reads file (respecting permissions if `--permission` is active by checking
     through `Isolate` or reading when unconfined — route `.load` through `Isolate` or a dedicated
     `eval_repl_file` check so `--permission` cannot be bypassed via `.load /etc/passwd`!).
     - **Security invariant (ADR-0011):** `.load` must honor the active `Policy` (`fs.read` or
       `Source`-class policy check matching `Isolate`). If unconfined, reads directly; if confined,
       checks `policy.check_fs_read(path)` before reading.

3. **`lib.rs`:**
   - `pub fn run(config: Config, options: ReplOptions) -> i32`
   - Prints welcome banner on TTY:
     `Welcome to onde v<version>. Type ".help" for more information.`
   - Loop:
     - Prompt `> ` when buffer is empty, `... ` when accumulating multiline input.
     - On `ReadEvent::Interrupt` (Ctrl-C):
       - If buffer non-empty → clear buffer, print newline, continue.
       - If buffer empty → first Ctrl-C prints `(To exit, press Ctrl+C again or Ctrl+D or type .exit)`;
         second consecutive Ctrl-C exits with `isolate.shutdown_repl()`.
     - On `ReadEvent::Eof` (Ctrl-D / piped EOF):
       - Flush/discard partial buffer, return `isolate.shutdown_repl()`.
     - On `ReadEvent::Line(line)`:
       - Reset consecutive Ctrl-C counter.
       - Check dot command (`.break`/`.exit` always; `.help`/`.clear`/`.load` when buffer empty).
       - Skip empty/whitespace-only lines when buffer empty.
       - Append to buffer; if `needs_more_input(&buf)` → continue prompting `... `.
       - Install `SIGINT` handler targeting `isolate.cancel_token()` during `isolate.eval_repl(...)`,
         restore default `SIGINT` afterwards.
       - Dispatch `ReplTurn`:
         - `Incomplete` → keep buffer, continue prompting `... `.
         - `Value(text)` → clear buffer, add to history, write `text\n` to stdout.
         - `Error(text)` → clear buffer, add to history, write `text\n` to stderr (or stdout on TTY
           matching Node).
         - `Exit(code)` → return `code`.

   **Unit tests (in `ln-repl`):**
   - `needs_more_input` for strings, escapes, template literals `${...}`, comments, regex-like
     slashes, brackets.
   - `parse_command` for `.help`, `.exit`, `.clear`, `.break`, `.load foo.js`, `.5` (not a command),
     `..` (unknown command).

### WP4 — CLI wiring & integration tests (`crates/ln-cli`)

1. **`crates/ln-cli/Cargo.toml`:** add `ln-repl = { path = "../ln-repl" }`.
2. **`crates/ln-cli/src/main.rs`:**
   - Add `-i` / `--interactive` boolean flag to `Cli`.
   - Reject `-i` combined with `-e`, `--check`, or `--test` with exit 1.
   - When `cli.interactive || (cli.file.is_none() && io::stdin().is_terminal())`:
     - Build `Config` with `argv = vec![exe]`, `expose_require = true`, and all shared `RunOptions`.
     - Call `ln_repl::run(config, ReplOptions::detect())`.
   - When `cli.file.is_none() && !cli.interactive && !io::stdin().is_terminal()`:
     - Keep existing `eprintln!("onde: expected a script (or -e EXPR)"); return 1;`.
3. **`crates/ln-cli/tests/cli.rs`:**
   - Verify `no_arguments_is_a_usage_error` stays green.
   - Add integration tests feeding piped stdin to `onde -i`:
     - arithmetic + persistent `const`/`let`/`function` across lines,
     - `{ a: 1 }` object literal and `_` / `_error`,
     - multiline function/object definition,
     - top-level `await Promise.resolve(42)`,
     - `.clear` resets bindings, `.break` cancels multiline, `.exit` exits 0, `.load` loads a file,
     - `process.exit(5)` exits with code 5,
     - `--permission` blocks `.load` of an ungranted file and confines JS `fs.readFileSync`.
4. **Update docs:**
   - Update `docs/adr/0016-repl.md` status from `proposed` to `accepted` and `docs/roadmap.md` row.

## 3. Design conventions locked in upfront

- **TTY vs non-TTY output:** On a TTY, print the welcome banner, `> ` / `... ` prompts, and ANSI
  colors from `util.inspect`. On non-TTY (`onde -i` with piped stdin), suppress the banner,
  prompts, and ANSI colors so `echo '1+1' | onde -i` produces clean `2\n` output.
- **`SIGINT` interruption on Unix:** register an async-signal-safe `libc::sigaction` handler during
  JS evaluation that sets a `static SIGINT_FLAG: AtomicBool` and flips the isolate's shared cancel
  token (reusing `Engine`'s existing bytecode safepoint check and waking the reactor). When
  evaluation returns, restore the previous `SIGINT` disposition and clear the cancel token so the
  REPL returns cleanly to `> `.
- **`.load` permission enforcement:** `.load <path>` checks the isolate's active permission policy
  (`fs.read`) before reading the file when `--permission` is enabled, preserving ADR-0011
  confinement in REPL sessions.

## 4. Verification checklist

- [ ] `cargo test --offline -p ln-repl` passes
- [ ] `cargo test --offline -p ln-engine -p ln-runtime` passes
- [ ] `cargo test --offline -p ln-cli` passes
- [ ] `cargo check --offline --no-default-features -p ln-cli` passes
- [ ] `ONDE=target/release/onde ./test/perm/run.sh` passes (inventory unchanged)
- [ ] `ONDE=target/release/onde ./test/conformance/run.sh` passes (262/262)
- [ ] Manual interactive TTY sanity check (arrows, history, Ctrl-A/E/K/U/W, multiline, `await`, Ctrl-C, `.clear`, `.exit`)
- [ ] `rustfmt --check` and `cargo clippy -p ln-repl -p ln-cli -- -D warnings` clean
