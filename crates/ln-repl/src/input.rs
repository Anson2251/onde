//! Lightweight JavaScript lexical completeness scanner for multiline REPL input (ADR-0016).
//!
//! Tracks quotes, template literals (including nested `${ ... }` expressions), `//` and `/* */`
//! comments, regex literals, and `()`, `[]`, `{}` balance. Returns `true` when the input is
//! clearly incomplete and the REPL should prompt `... ` without invoking the parser yet.
//!
//! Syntactic continuations with balanced delimiters (such as `1 +` or `if (true)`) are caught by
//! QuickJS-NG returning `ReplTurn::Incomplete`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LexState {
    Normal,
    SingleQuote,
    DoubleQuote,
    Template,
    LineComment,
    BlockComment,
    Regex { in_char_class: bool },
}

/// Returns `true` if `source` leaves a string, template literal, block comment, or delimiter
/// (`(`, `[`, `{`) unclosed at end of input.
pub fn needs_more_input(source: &str) -> bool {
    let mut state = LexState::Normal;
    let mut escaped = false;
    let mut parens: i32 = 0;
    let mut brackets: i32 = 0;
    let mut braces: i32 = 0;
    // Records the `braces` depth at which each nested `${ ... }` template expression began.
    let mut template_braces: Vec<i32> = Vec::new();
    // Heuristic for distinguishing `/regex/` from division `a / b`.
    let mut prev_allows_regex = true;
    let mut prev_ident_or_num = false;

    let chars: Vec<char> = source.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        match state {
            LexState::Normal => {
                if ch == '/' && next == Some('/') {
                    state = LexState::LineComment;
                    i += 2;
                    continue;
                }
                if ch == '/' && next == Some('*') {
                    state = LexState::BlockComment;
                    i += 2;
                    continue;
                }
                if ch == '/' && prev_allows_regex {
                    state = LexState::Regex {
                        in_char_class: false,
                    };
                    escaped = false;
                    prev_allows_regex = false;
                    prev_ident_or_num = false;
                    i += 1;
                    continue;
                }
                match ch {
                    '\'' => {
                        state = LexState::SingleQuote;
                        escaped = false;
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '"' => {
                        state = LexState::DoubleQuote;
                        escaped = false;
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '`' => {
                        state = LexState::Template;
                        escaped = false;
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '(' => {
                        parens += 1;
                        prev_allows_regex = true;
                        prev_ident_or_num = false;
                    }
                    ')' => {
                        parens -= 1;
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '[' => {
                        brackets += 1;
                        prev_allows_regex = true;
                        prev_ident_or_num = false;
                    }
                    ']' => {
                        brackets -= 1;
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '{' => {
                        braces += 1;
                        prev_allows_regex = true;
                        prev_ident_or_num = false;
                    }
                    '}' => {
                        braces -= 1;
                        if template_braces.last().copied() == Some(braces) {
                            template_braces.pop();
                            state = LexState::Template;
                            escaped = false;
                            prev_allows_regex = false;
                            prev_ident_or_num = false;
                        } else {
                            prev_allows_regex = true;
                            prev_ident_or_num = false;
                        }
                    }
                    c if c.is_whitespace() => {
                        // Whitespace does not change `prev_allows_regex`, except after keywords
                        // like `return` / `throw` (handled below when scanning identifiers).
                        prev_ident_or_num = false;
                    }
                    c if is_ident_start(c) => {
                        let start = i;
                        while i + 1 < chars.len() && is_ident_continue(chars[i + 1]) {
                            i += 1;
                        }
                        let word: String = chars[start..=i].iter().collect();
                        prev_allows_regex = matches!(
                            word.as_str(),
                            "return"
                                | "throw"
                                | "case"
                                | "typeof"
                                | "void"
                                | "delete"
                                | "in"
                                | "instanceof"
                                | "of"
                                | "new"
                                | "await"
                                | "yield"
                                | "else"
                                | "do"
                        );
                        prev_ident_or_num = true;
                    }
                    c if c.is_ascii_digit() => {
                        prev_allows_regex = false;
                        prev_ident_or_num = true;
                    }
                    '.' => {
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                    }
                    '+' | '-' if prev_ident_or_num && next == Some(ch) => {
                        // Postfix `++` / `--` is followed by division, not a regex literal.
                        prev_allows_regex = false;
                        prev_ident_or_num = false;
                        i += 1;
                    }
                    _ => {
                        // Operators, punctuation (`=`, `,`, `;`, `:`, `?`, `!`, `&`, `|`, etc.)
                        prev_allows_regex = true;
                        prev_ident_or_num = false;
                    }
                }
            }
            LexState::SingleQuote => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '\'' || ch == '\n' {
                    state = LexState::Normal;
                }
            }
            LexState::DoubleQuote => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '"' || ch == '\n' {
                    state = LexState::Normal;
                }
            }
            LexState::Template => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '`' {
                    state = LexState::Normal;
                } else if ch == '$' && next == Some('{') {
                    template_braces.push(braces);
                    braces += 1;
                    state = LexState::Normal;
                    prev_allows_regex = true;
                    prev_ident_or_num = false;
                    i += 2;
                    continue;
                }
            }
            LexState::LineComment => {
                if ch == '\n' {
                    state = LexState::Normal;
                }
            }
            LexState::BlockComment => {
                if ch == '*' && next == Some('/') {
                    state = LexState::Normal;
                    i += 2;
                    continue;
                }
            }
            LexState::Regex { in_char_class } => {
                if escaped {
                    escaped = false;
                } else if ch == '\\' {
                    escaped = true;
                } else if ch == '\n' {
                    // Regex literals cannot span newlines; bail back to Normal so QuickJS reports
                    // the syntax error cleanly.
                    state = LexState::Normal;
                } else if ch == '[' && !in_char_class {
                    state = LexState::Regex {
                        in_char_class: true,
                    };
                } else if ch == ']' && in_char_class {
                    state = LexState::Regex {
                        in_char_class: false,
                    };
                } else if ch == '/' && !in_char_class {
                    state = LexState::Normal;
                }
            }
        }

        i += 1;
    }

    // In JavaScript, single- and double-quoted strings cannot span an unescaped newline.
    // If input ends inside one without a trailing `\` line continuation, return `false` so JS
    // reports an immediate SyntaxError instead of trapping the user in `... ` continuation mode.
    if matches!(state, LexState::SingleQuote | LexState::DoubleQuote) {
        return escaped;
    }

    matches!(state, LexState::Template | LexState::BlockComment)
        || parens > 0
        || brackets > 0
        || braces > 0
        || !template_braces.is_empty()
}

fn is_ident_start(ch: char) -> bool {
    ch == '_' || ch == '$' || ch.is_alphabetic()
}

fn is_ident_continue(ch: char) -> bool {
    is_ident_start(ch) || ch.is_ascii_digit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_unclosed_delimiters_strings_comments_and_templates() {
        assert!(needs_more_input("function f() {"));
        assert!(needs_more_input("const a = [1, 2"));
        assert!(needs_more_input("foo(1, 2"));
        assert!(needs_more_input("/* open comment"));
        assert!(needs_more_input("`unclosed template"));
        assert!(needs_more_input("`hello ${1 +"));
        assert!(needs_more_input("`nested ${`inner ${1}`"));
        // Trailing backslash line continuations inside single/double quotes DO continue.
        assert!(needs_more_input("'line continuation \\"));
        assert!(needs_more_input("\"line continuation \\"));
    }

    #[test]
    fn does_not_trap_unclosed_single_or_double_quotes_without_line_continuation() {
        assert!(!needs_more_input("'unclosed single"));
        assert!(!needs_more_input("\"open double"));
        assert!(!needs_more_input("'escaped quote \\'"));
        assert!(!needs_more_input("'escaped backslash \\\\"));
        assert!(!needs_more_input("foo('unclosed"));
        // Completed line continuation is complete.
        assert!(!needs_more_input("'line1 \\\nline2'"));
    }

    #[test]
    fn recognizes_complete_expressions_including_regex_and_comments() {
        assert!(!needs_more_input("1 + 2"));
        assert!(!needs_more_input("{ a: 1 }"));
        assert!(!needs_more_input("function f() { return 1; }"));
        assert!(!needs_more_input("`hello ${1 + 2} world`"));
        assert!(!needs_more_input("`nested ${`inner ${1}`}`"));
        assert!(!needs_more_input("const s = '{ not a brace';"));
        assert!(!needs_more_input("1 + 2 // { comment brace"));
        assert!(!needs_more_input("/* { */ 42"));
        assert!(!needs_more_input("const re = /foo(bar[']/;"));
        assert!(!needs_more_input("const x = 10 / 2 / 5;"));
        assert!(!needs_more_input("return /a(b/;"));
        // Stray closing delimiters should NOT trap the user in continuation mode.
        assert!(!needs_more_input("}"));
        assert!(!needs_more_input(")"));
    }
}
