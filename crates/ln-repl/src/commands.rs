//! Dot-command parser and help text for the REPL (ADR-0016).

/// Built-in REPL dot commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Help,
    Exit,
    Clear,
    Break,
    Load(String),
    UnexpectedArgs(&'static str),
    Unknown(String),
}

pub const HELP_TEXT: &str = "\
.break    Sometimes you get stuck, this gets you out
.clear    Reset the REPL context to a fresh isolate
.exit     Exit the REPL
.help     Print this help message
.load     Load JS from a file into the REPL session

Press Ctrl+C to abort current expression, Ctrl+D to exit the REPL";

/// Parse a REPL dot command from a submitted line.
///
/// Returns `None` for ordinary JavaScript input, including numeric literals starting with a
/// leading decimal point like `.5` or `.123e4`.
pub fn parse_command(line: &str) -> Option<Command> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix('.')?;
    // `.5`, `.123`, etc. are JS numeric literals, not dot commands.
    if rest.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }

    let (cmd, arg) = match trimmed.find(char::is_whitespace) {
        Some(idx) => (&trimmed[..idx], trimmed[idx..].trim()),
        None => (trimmed, ""),
    };

    Some(match cmd {
        ".help" => {
            if arg.is_empty() {
                Command::Help
            } else {
                Command::UnexpectedArgs(".help")
            }
        }
        ".exit" => {
            if arg.is_empty() {
                Command::Exit
            } else {
                Command::UnexpectedArgs(".exit")
            }
        }
        ".clear" => {
            if arg.is_empty() {
                Command::Clear
            } else {
                Command::UnexpectedArgs(".clear")
            }
        }
        ".break" => {
            if arg.is_empty() {
                Command::Break
            } else {
                Command::UnexpectedArgs(".break")
            }
        }
        ".load" => Command::Load(arg.to_owned()),
        other => Command::Unknown(other.to_owned()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_known_and_unknown_dot_commands() {
        assert_eq!(parse_command(".help"), Some(Command::Help));
        assert_eq!(parse_command("  .exit  "), Some(Command::Exit));
        assert_eq!(parse_command(".clear"), Some(Command::Clear));
        assert_eq!(parse_command(".break"), Some(Command::Break));
        assert_eq!(
            parse_command(".load ./foo.js"),
            Some(Command::Load("./foo.js".to_owned()))
        );
        assert_eq!(
            parse_command(".load   /tmp/a b.js  "),
            Some(Command::Load("/tmp/a b.js".to_owned()))
        );
        assert_eq!(parse_command(".load"), Some(Command::Load(String::new())));
        assert_eq!(
            parse_command(".wat"),
            Some(Command::Unknown(".wat".to_owned()))
        );
        assert_eq!(parse_command(".."), Some(Command::Unknown("..".to_owned())));
        assert_eq!(
            parse_command(".help extra"),
            Some(Command::UnexpectedArgs(".help"))
        );
        assert_eq!(
            parse_command(".exit 1"),
            Some(Command::UnexpectedArgs(".exit"))
        );
        assert_eq!(
            parse_command(".clear now"),
            Some(Command::UnexpectedArgs(".clear"))
        );
        assert_eq!(
            parse_command(".break it"),
            Some(Command::UnexpectedArgs(".break"))
        );
    }

    #[test]
    fn ignores_numeric_literals_and_plain_js() {
        assert_eq!(parse_command(".5"), None);
        assert_eq!(parse_command(".5 + .25"), None);
        assert_eq!(parse_command("1 + 1"), None);
        assert_eq!(parse_command(""), None);
    }
}
