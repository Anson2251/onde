# Interactive REPL Specification

- **Version:** 1.0 (Draft)
- **Status:** Normative (reflects current implementation)
- **Related:** [ADR-0016](../adr/0016-repl.md), [repl-plan.md](../plans/repl-plan.md), [ADR-0011](../adr/0011-permissions.md)

---

## 1. Scope & Terminology

This specification normatively defines the `onde` interactive Read-Eval-Print Loop (REPL), spanning `crates/ln-cli` invocation and feature gating, `crates/ln-repl` terminal handling, line editing, multiline buffering, history, and dot commands, and `crates/ln-runtime/src/repl.rs` + `crates/ln-engine` evaluation, top-level `await`, special globals, formatting, and signal interruption.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be interpreted as described in RFC 2119.

- **Crate Boundary:** `crates/ln-repl` is linked exclusively into `ln-cli` (`onde`) and depends only on `ln-runtime` (with `features = ["repl"]`) and `libc` on Unix. `ln-embed` and compiled standalone executables (`ondec`) **MUST NOT** compile or link `ln-repl` or `ln-runtime`'s `repl` seam.
- **Zero New Host Surface:** The REPL **MUST NOT** add properties to `globalThis.__ln_host` or `globalThis.__ln_*`.

---

## 2. Cargo Feature Gating & CLI Invocation

### 2.1 Feature Flag (`repl`)

Both `ln-cli` and `ln-runtime` define a `repl` Cargo feature enabled in `default` (`ln-cli/Cargo.toml`: `repl = ["dep:ln-repl", "ln-runtime/repl"]`).

- When `repl` is **disabled** (e.g. `cargo build -p ln-cli --no-default-features`):
  - `onde -i` / `onde --interactive` **MUST** print `onde: REPL is disabled in this build (rebuild with the \`repl\` feature)` to stderr and exit `1`.
  - Bare `onde` (no arguments) **MUST** fall through to the standard usage error (`onde: expected a script (or -e EXPR)`) and exit `1`.

### 2.2 Invocation Modes (`crates/ln-cli/src/main.rs`)

| Invocation | `stdin` is TTY | `stdin` is NOT TTY |
| --- | --- | --- |
| `onde` (no `FILE`, `-e`, `--check`, `--test`) | Enters TTY REPL | Prints usage error to stderr, exits `1` |
| `onde -i` / `onde --interactive` | Enters TTY REPL | Enters piped (non-TTY) REPL |
| `onde -i` combined with `FILE`, `-e`, `--check`, or `--test` | Prints `onde: --interactive cannot be combined with a script, -e, --check, or --test` to stderr, exits `1` | Same |

The REPL isolate inherits all standard `onde` CLI flags (`--permission`, `--permission-file`, `--allow-*`, `--max-old-space-size`, `--max-microtasks`, `--microtask-timeout`, `--io-threads`, `--async-stack-traces`, `--trace-events`, `--trace-gc`, `--trace-ffi`, `--timing`), sets `config.expose_require = true`, and passes `argv = [exe]`.

### 2.3 TTY vs Non-TTY Mode (`crates/ln-repl/src/lib.rs`)

`ReplOptions::detect` inspects `io::stdin().is_terminal()`, `io::stdout().is_terminal()`, and `NO_COLOR`:

| Aspect | TTY Mode (`interactive_tty = true`) | Piped Mode (`interactive_tty = false`) |
| --- | --- | --- |
| Welcome banner | Prints `Welcome to onde v<version>.\nType ".help" for more information.` to stdout | Suppressed |
| Prompts | `> ` (empty buffer), `... ` (continuation) | Suppressed |
| Line reader | Raw-mode byte editor (`Editor::read_raw_line`) | `BufRead::read_line` (strips trailing `\n` and `\r\n`) |
| `util.inspect` colors | `true` iff `stdout` is TTY and `NO_COLOR` is unset or empty | `false` |
| JS evaluation errors (`ReplTurn::Error`) | Printed to **stdout** | Printed to **stderr** |
| Dot-command errors / host failures | Printed to **stderr** | Printed to **stderr** |

---

## 3. Terminal Raw Mode, Keybindings & History

### 3.1 Per-Line Raw Mode (`crates/ln-repl/src/tty.rs`)

On Unix TTYs, `RawModeGuard::enter()` saves `termios` on `STDIN_FILENO` (`fd 0`) and clears `BRKINT`, `ICRNL`, `INPCK`, `ISTRIP`, `IXON` (`c_iflag`) and `ECHO`, `ICANON`, `IEXTEN`, `ISIG` (`c_lflag`), sets `CS8`, `VMIN = 1`, `VTIME = 0`, preserving `OPOST`, via `tcsetattr(..., TCSANOW, ...)`. `RawModeGuard::drop()` unconditionally restores the saved `termios` **before** every JavaScript evaluation turn and before exit so user JS output, child processes, and `SIGINT` observe cooked mode.

### 3.2 Raw-Mode Keybindings (`crates/ln-repl/src/editor.rs`)

| Key / Sequence | Byte(s) / Escape | Action |
| --- | --- | --- |
| Enter | `0x0D` (`\r`), `0x0A` (`\n`) | Emit `\r\n`, submit current line |
| Ctrl-C | `0x03` | Emit `\r\n`, return `ReadEvent::Interrupt` |
| Ctrl-D | `0x04` | Empty line: emit `\r\n`, return `ReadEvent::Eof`; non-empty: forward delete at cursor |
| Ctrl-A / Home | `0x01`, `ESC[H`, `ESC[1~`, `ESC[7~`, `ESCOH` | Move cursor to start of line |
| Ctrl-E / End | `0x05`, `ESC[F`, `ESC[4~`, `ESC[8~`, `ESCOF` | Move cursor to end of line |
| Ctrl-B / Left | `0x02`, `ESC[D`, `ESCOD` | Move cursor left one char |
| Ctrl-F / Right | `0x06`, `ESC[C`, `ESCOC` | Move cursor right one char |
| Ctrl-P / Up | `0x10`, `ESC[A`, `ESCOA` | Older history entry (saves unsent draft on first step) |
| Ctrl-N / Down | `0x0E`, `ESC[B`, `ESCOB` | Newer history entry (restores saved draft past newest) |
| Backspace / Ctrl-H | `0x7F`, `0x08` | Delete character before cursor |
| Delete | `ESC[3~` | Delete character at cursor |
| Ctrl-K | `0x0B` | Kill from cursor to end of line |
| Ctrl-U | `0x15` | Kill from start of line to cursor |
| Ctrl-W | `0x17` | Kill trailing whitespace and preceding non-whitespace word |
| Ctrl-L | `0x0C` | Clear screen (`\x1b[2J\x1b[H`) and redraw prompt + buffer |
| Printable UTF-8 (`>= 0x20`) | 1–4 byte UTF-8 | Decode and insert char at cursor |
| Other control bytes (incl. Tab `0x09`) | — | Ignored (no tab completion in v1) |

### 3.3 In-Memory History

- Session-scoped only (no disk persistence), bounded to `1000` entries (`DEFAULT_HISTORY_LIMIT`); pushing past capacity evicts the oldest entry.
- Blank/whitespace-only entries and exact consecutive duplicates **MUST NOT** be stored.
- Completed JS inputs (both `ReplTurn::Value` and `ReplTurn::Error`) and successful `.load <path>` commands are pushed; other dot commands are not.
- History survives `.clear`.

---

## 4. Multiline Input & Dot Commands

### 4.1 Two-Stage Multiline Continuation

1. **Fast Lexical Pre-Check (`crates/ln-repl/src/input.rs#needs_more_input`):** Scans accumulated `buffer` tracking `'...'`, `"..."`, `` `...` `` (including nested `${ ... }` brace depths), `//` and `/* ... */` comments, `/regex/` (using preceding-token heuristics), and `()`, `[]`, `{}` balance. Returns `true` if any string/template/block comment is unclosed, any delimiter count is `> 0`, or `template_braces` is non-empty. Stray closing delimiters (e.g. `}`) do not trigger continuation.
2. **Engine EOF Recovery (`crates/ln-engine/src/lib.rs#is_incomplete_syntax_error`):** When QuickJS throws a synchronous `SyntaxError`, recoverable EOF messages (`"Unexpected end of input"`, `"unexpected end of string"`, `"unexpected end of comment"`, `"unexpected end of regexp"`, `"unexpected token in expression: ''"`, plus EOF-positioned `"invalid property name"`, `"invalid switch statement"`, `"expecting catch or finally"`, `"expected '}' after template expression"`, `"expecting '}'`) return `ReplTurn::Incomplete`, appending `\n` and prompting `... ` for the next line.

### 4.2 Dot Commands (`crates/ln-repl/src/commands.rs`)

A trimmed line starting with `.` followed by a non-ASCII-digit character (so numeric literals like `.5` remain JS) is parsed as a dot command. When `buffer` is **empty**, all five commands are recognized; when `buffer` is **non-empty**, only `.break` and `.exit` are recognized so multiline method chains (e.g. `[1, 2]\n  .map(...)`) remain valid JS.

| Command | Active Mid-Buffer | Semantics |
| --- | --- | --- |
| `.help` | No | Prints command list and shortcut summary to stdout. |
| `.exit` | Yes | Calls `isolate.shutdown_repl()` and exits with the isolate's exit code. |
| `.clear` | No | Shuts down the current isolate and constructs a fresh `Isolate::new(config.clone())` (preserving CLI config and editor history). |
| `.break` | Yes | Clears the pending multiline buffer and returns to `> ` (no-op when empty). |
| `.load <file>` | No | Reads `<file>` via `isolate.read_repl_file` and evaluates the entire file in one `eval_repl` turn. Empty argument prints `Usage: .load <file>` to stderr; read failure prints `Failed to load: <path> (<err>)` to stderr; EOF syntax error prints `Uncaught SyntaxError: Unexpected end of input`. |

`.save` and `.editor` are **not** implemented; any unrecognized `.word` prints `Invalid REPL keyword: <word>` to stderr.

---

## 5. Evaluation Semantics, Top-Level `await`, Formatting & Signals

### 5.1 Evaluation & Object-Literal Wrapping (`crates/ln-runtime/src/repl.rs`)

- **Object-Literal Heuristic:** If `source.trim()` starts with `{` and ends with `}`, the runtime test-compiles `({ ... })` with `JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_ASYNC | JS_EVAL_FLAG_COMPILE_ONLY`. If it parses cleanly, the wrapped expression is evaluated (so `{ a: 1 }` yields an object rather than a labeled block); otherwise the original source runs (so `{ let x = 2; x * 3 }` executes as a block).
- **Execution Flags:** Input runs via `eval_repl_raw` with `global: true`, `strict: false`, `promise: true`, `filename: "REPL"`, preserving `let`/`const`/`var`/`function`/`class` bindings in global scope across turns and supporting top-level `await`.
- **Completion Unwrapping:** QuickJS wraps `JS_EVAL_FLAG_ASYNC` completion in `{ value }`, so an un-`await`ed `Promise.resolve(42)` resolves the turn to the `Promise` object itself rather than assimilating it.
- **Event Loop Draining:** Each turn drains microtasks (`checkpoint_all`) and event-loop turns (`Turn::Timer`, `Turn::Immediate`, `Turn::Completion`, `Turn::Wait` sliced to `25 ms` for prompt interrupt responsiveness) until the eval promise settles, `process.exit` is requested, cancellation fires, a microtask budget is exceeded, or `Turn::BeforeExit`/`Turn::Exit` indicates no active handles remain (in which case an unsettled `await` returns `ReplTurn::Value("undefined")` without firing `'exit'` listeners). Background uncaught errors during a turn are reported without killing the REPL.

### 5.2 Special Globals (`_` and `_error`) & Formatting

- On the first turn, non-enumerable, writable, configurable data properties `_` and `_error` (initialized to `undefined`) are defined on `globalThis`.
- After a fulfilled turn, `_` is updated if its own property descriptor is still a writable data property without getters/setters (or absent). After a synchronous throw or rejected await, `_error` is updated under the same rule.
- Fulfilled values are formatted with `util.inspect(value, { colors })` (falling back to `"undefined"` / `"<unprintable>"`).
- Errors are formatted as `Uncaught <body/inspect>` (except out-of-memory errors, printed verbatim).

### 5.3 Ctrl-C, Ctrl-D & Exit Semantics

- **During Input (TTY):**
  - `Ctrl-C` with a non-empty multiline buffer discards the buffer, resets the Ctrl-C counter, and returns to `> `.
  - `Ctrl-C` on an empty buffer increments the counter; on the first press prints `(To exit, press Ctrl+C again or Ctrl+D or type .exit)`, and on the second consecutive press exits cleanly via `shutdown_repl()`. Any submitted line resets the counter.
  - `Ctrl-D` on an empty line (or EOF on stdin) exits cleanly via `shutdown_repl()`.
- **During JS Execution (Unix):** `sigint::Guard` temporarily installs an async-signal-safe `SIGINT` handler that sets `isolate.cancel_token()`, interrupting tight JS loops and `25 ms`-sliced waits, resetting scheduler/budget state (`reset_after_interrupt`), printing `Interrupted`, and keeping the isolate alive.
- **Clean Shutdown:** `shutdown_repl()` fires `process` `'exit'` listeners once and returns `process.exitCode` (default `0`). `process.exit(code)` returns `ReplTurn::Exit(code)` immediately.

### 5.4 Runtime Seam Contract (`crates/ln-runtime/src/repl.rs`)

When the `repl` Cargo feature is enabled, `ln_runtime::Isolate` exposes four narrow methods consumed by `ln-repl`:

| Symbol | Signature | Normative Behavior |
| --- | --- | --- |
| `Isolate::eval_repl` | `(&mut self, source: &str, opts: ReplEvalOptions) -> Result<ReplTurn, Failure>` | Evaluates one turn in global async mode; returns `ReplTurn::Value(String)`, `ReplTurn::Error(String)`, `ReplTurn::Incomplete`, or `ReplTurn::Exit(i32)`. |
| `Isolate::shutdown_repl` | `(&mut self) -> i32` | Idempotently finalizes the isolate (`finish(None)`), emitting `'exit'` once and returning the final exit code. |
| `Isolate::cancel_token` | `(&self) -> Arc<AtomicBool>` | Returns the cooperative cancellation flag polled by QuickJS's interrupt handler and the `SIGINT` guard. |
| `Isolate::read_repl_file` | `(&self, path: &Path) -> Result<String, String>` | Reads UTF-8 file text through `modules::read_class(..., Class::Data, permit)` for `.load`. |

---

## 6. Security & Permissions

- Passing `--permission` (with `--permission-file` or `--allow-*`) confines the REPL isolate identically to script execution, and `.clear` preserves the exact same `Policy` on the replacement isolate.
- `.load <file>` reads through `modules::read_class(path, Class::Data, permit)`, enforcing `fs.read` (`ERR_ACCESS_DENIED` when ungranted).
- All built-in APIs (`fs`, `net`, `child_process`, `onde:ffi`, `node:sqlite`, `process.env`) enforce the isolate's permission policy during REPL turns.

---

## 7. Verification & Conformance

| Suite | Command | Coverage |
| --- | --- | --- |
| Line editor, scanner & command unit tests | `cargo test -p ln-repl` | `editor::tests`, `input::tests`, `commands::tests` (UTF-8 editing, ANSI escapes, history, multiline scanner, dot commands) |
| Runtime REPL seam unit tests | `cargo test -p ln-runtime repl` | Persistent bindings, object literal vs block, `_`/`_error`, top-level `await`, rejection recovery, incomplete syntax, `process.exit`, cancel-token interruption, `--permission` on `.load` |
| Engine REPL syntax unit tests | `cargo test -p ln-engine repl` | `is_incomplete_syntax_error`, `check_repl_syntax` |
| CLI end-to-end REPL tests | `cargo test -p ln-cli --test cli repl` | Piped `onde -i`, multiline + `await`, dot commands, `process.exit`, conflicting flags, `--permission` |
| Feature-disabled CLI test | `cargo test -p ln-cli --no-default-features --test cli repl_disabled` | Confirms `onde -i` diagnostic when `repl` feature is compiled out |
