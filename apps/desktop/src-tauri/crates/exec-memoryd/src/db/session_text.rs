//! Human-readable text from stored session events.
//!
//! Harnesses and Exec wrap a person's prompt in instructions, environment
//! blocks, and request tags. These helpers recover the words a person typed so
//! lists and evidence can show them instead of native IDs or raw preambles.

/// Leading blocks that are instructions or metadata, never a person's request.
const INJECTED_PREFIXES: &[&str] = &[
    "# AGENTS.md instructions",
    "<environment_context>",
    "<user_instructions>",
    "<INSTRUCTIONS>",
    "<permissions",
    "<system-reminder>",
    "<turn_aborted>",
    "<user_shell_command>",
    "<command-name>",
    "<local-command",
    "Caveat: The messages below were generated",
    "The following is the Codex agent history",
    "This is an Exec Managed chat",
];

/// Exec's browser steering is prepended to a first prompt; its last line ends the preamble.
const EXEC_BROWSER_PREAMBLE: &str = "## Exec built-in browser";
const EXEC_BROWSER_PREAMBLE_END: &str = "when the error is actionable.";

/// Returns the request a person typed, or `None` when the message is only
/// injected context.
pub fn person_request(raw: &str) -> Option<String> {
    let text = raw.trim();
    if let Some(inner) = between(text, "<USER_REQUEST>", "</USER_REQUEST>") {
        return non_empty(inner);
    }
    if text.starts_with(EXEC_BROWSER_PREAMBLE) {
        let (_, rest) = text.split_once(EXEC_BROWSER_PREAMBLE_END)?;
        return non_empty(rest);
    }
    if INJECTED_PREFIXES
        .iter()
        .any(|prefix| text.starts_with(prefix))
    {
        return None;
    }
    non_empty(text)
}

/// Collapses whitespace and truncates on a character boundary.
pub fn one_line(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&collapsed, max_chars)
}

/// Truncates on a character boundary, keeping line breaks.
pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let kept: String = text.chars().take(max_chars.saturating_sub(3)).collect();
    format!("{}...", kept.trim_end())
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = text.find(open)? + open.len();
    let end = text[start..].find(close)? + start;
    Some(&text[start..end])
}

fn non_empty(text: &str) -> Option<String> {
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_antigravity_request_tags() {
        let raw = "<USER_REQUEST>\nFix the usage button\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>";
        assert_eq!(person_request(raw).as_deref(), Some("Fix the usage button"));
    }

    #[test]
    fn strips_exec_browser_preamble() {
        let raw = "## Exec built-in browser\n\nYou are running inside Exec.\nInspect a failed `browser_*` call and retry with corrected arguments when the error is actionable.\n\nOpen three tabs";
        assert_eq!(person_request(raw).as_deref(), Some("Open three tabs"));
    }

    #[test]
    fn skips_injected_instructions() {
        assert_eq!(
            person_request("# AGENTS.md instructions for ~/repo\n<INSTRUCTIONS>"),
            None
        );
        assert_eq!(person_request("<environment_context>\n<cwd>/x</cwd>"), None);
        assert_eq!(person_request("   "), None);
    }

    #[test]
    fn keeps_plain_prompts_and_truncates_safely() {
        assert_eq!(
            person_request("  who created you ?  ").as_deref(),
            Some("who created you ?")
        );
        assert_eq!(one_line("a\n\n b   c", 80), "a b c");
        assert_eq!(one_line("ééééééééééé", 6), "ééé...");
    }
}
