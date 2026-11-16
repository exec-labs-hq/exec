//! What the coding agent is told about a picture the person drew on: where it is, and where on
//! their computer it was taken. Plain text only, taken from the system when they drew.

use serde::Serialize;

/// The most characters of an app or window name passed on.
pub const MAX_NAME_CHARS: usize = 160;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Drawing {
    /// The saved picture, for the agent to open.
    pub path: String,
    pub app: String,
    pub window: String,
    pub display: String,
}

/// `text` as one short line: control characters become spaces and the length is bounded, so a
/// window title cannot carry anything but its words into the agent's request.
pub fn clean(text: &str, max_chars: usize) -> String {
    let line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    line.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

/// "display 2 of 3": which screen it was, for a person with more than one.
pub fn display_label(index: usize, total: usize) -> String {
    format!("display {index} of {total}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_becomes_one_bounded_line() {
        assert_eq!(clean("a\nb\t c\u{7}d", 50), "a b c d");
        assert_eq!(clean("  spaced   out  ", 50), "spaced out");
        assert_eq!(
            clean(&"é".repeat(300), MAX_NAME_CHARS).chars().count(),
            MAX_NAME_CHARS
        );
        assert_eq!(clean("", 5), "");
    }

    #[test]
    fn the_display_is_named_by_position() {
        assert_eq!(display_label(2, 3), "display 2 of 3");
    }
}
