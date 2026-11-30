//! CommonMark fence-aware Exec managed block splitting, CRLF preservation, and CLAUDE.md import formatting.
use crate::exec::{MANAGED_BLOCK_END, MANAGED_BLOCK_START};
use crate::reliability::ServiceError;

const CLAUDE_IMPORT: &str = "@AGENTS.md";
const CLAUDE_DOT_IMPORT: &str = "@./AGENTS.md";

fn parse_opening_fence(line: &str) -> Option<(u8, usize)> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return None;
    }
    let rest = &line.as_bytes()[spaces..];
    let &ch = rest.first()?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let run = rest.iter().take_while(|&&b| b == ch).count();
    if run < 3 || (ch == b'`' && rest[run..].contains(&b'`')) {
        return None;
    }
    Some((ch, run))
}

fn is_closing_fence(line: &str, ch: u8, min_len: usize) -> bool {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return false;
    }
    let rest = &line.as_bytes()[spaces..];
    let run = rest.iter().take_while(|&&b| b == ch).count();
    run >= min_len && rest[run..].iter().all(|&b| b == b' ' || b == b'\t')
}

fn for_each_unfenced_line(text: &str, mut visit: impl FnMut(usize, &str)) {
    let mut fence: Option<(u8, usize)> = None;
    let mut pos = 0;
    for raw_line in text.split('\n') {
        let start = pos;
        pos += raw_line.len() + 1;
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        match fence {
            None => {
                if let Some(opened) = parse_opening_fence(line) {
                    fence = Some(opened);
                } else {
                    visit(start, line);
                }
            }
            Some((ch, min_len)) => {
                if is_closing_fence(line, ch, min_len) {
                    fence = None;
                }
            }
        }
    }
}

pub(super) fn has_unfenced_exec_marker(text: &str) -> bool {
    let mut found = false;
    for_each_unfenced_line(text, |_, line| {
        let trimmed = line.trim();
        if trimmed == MANAGED_BLOCK_START || trimmed == MANAGED_BLOCK_END {
            found = true;
        }
    });
    found
}

fn scaffold_conflict() -> ServiceError {
    ServiceError::new(
        "exec_scaffold_conflict",
        "AGENTS.md has malformed Exec markers. Fix them before saving.",
        false,
    )
}

pub(super) fn split(text: &str) -> Result<(&str, Option<&str>, &str), ServiceError> {
    split_inner(text, false)
}

pub(super) fn split_bounded(
    text: &str,
    truncated: bool,
) -> Result<(&str, Option<&str>, &str), ServiceError> {
    split_inner(text, truncated)
}

fn split_inner(
    text: &str,
    allow_truncated_block: bool,
) -> Result<(&str, Option<&str>, &str), ServiceError> {
    let mut starts = Vec::new();
    let mut ends = Vec::new();
    for_each_unfenced_line(text, |line_start, line| {
        let trimmed = line.trim();
        let lead = line.len() - line.trim_start().len();
        if trimmed == MANAGED_BLOCK_START {
            starts.push(line_start + lead);
        } else if trimmed == MANAGED_BLOCK_END {
            ends.push(line_start + lead);
        }
    });
    match (starts.as_slice(), ends.as_slice()) {
        ([], []) => Ok((text, None, "")),
        ([start], [end]) if start < end => {
            let stop = end + MANAGED_BLOCK_END.len();
            Ok((&text[..*start], Some(&text[*start..stop]), &text[stop..]))
        }
        ([start], []) if allow_truncated_block => Ok((&text[..*start], Some(&text[*start..]), "")),
        _ => Err(scaffold_conflict()),
    }
}

pub(super) fn uses_crlf(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut saw_crlf = false;
    for (idx, &byte) in bytes.iter().enumerate() {
        if byte == b'\n' {
            if idx == 0 || bytes[idx - 1] != b'\r' {
                return false;
            }
            saw_crlf = true;
        }
    }
    saw_crlf
}

pub(super) fn normalize_newlines(text: &str, nl: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for (idx, raw) in text.split('\n').enumerate() {
        if idx > 0 {
            out.push_str(nl);
        }
        out.push_str(raw.strip_suffix('\r').unwrap_or(raw));
    }
    out
}

pub(super) fn person_text(before: &str, after: &str, nl: &str) -> String {
    let (before, after) = (before.trim(), after.trim());
    match (before.is_empty(), after.is_empty()) {
        (_, true) => before.to_owned(),
        (true, false) => after.to_owned(),
        (false, false) => format!("{before}{nl}{nl}{after}"),
    }
}

/// Renders the next `AGENTS.md` text, or `None` when a blockless file should be absent/deleted.
pub(super) fn render_agents_md(
    person: &str,
    existing: Option<&str>,
) -> Result<Option<String>, ServiceError> {
    let nl = if existing.is_some_and(uses_crlf) {
        "\r\n"
    } else {
        "\n"
    };
    let (before, block, after) = match existing {
        Some(text) => split(text)?,
        None => ("", None, ""),
    };
    if person.is_empty() {
        return Ok(block.map(|b| format!("{b}{nl}")));
    }
    let person_nl = normalize_newlines(person, nl);
    let Some(block) = block else {
        return Ok(Some(format!("{person_nl}{nl}")));
    };
    let (before_t, after_t) = (before.trim(), after.trim());
    if before_t.is_empty() && !after_t.is_empty() {
        return Ok(Some(format!("{block}{nl}{nl}{person_nl}{nl}")));
    }
    if !before_t.is_empty() && !after_t.is_empty() {
        let after_nl = normalize_newlines(after_t, nl);
        if person_nl == after_nl {
            return Ok(Some(format!("{block}{nl}{nl}{after_nl}{nl}")));
        }
        let suffix = format!("{nl}{nl}{after_nl}");
        if let Some(prefix) = person_nl.strip_suffix(&suffix) {
            let prefix_t = prefix.trim();
            if prefix_t.is_empty() {
                return Ok(Some(format!("{block}{nl}{nl}{after_nl}{nl}")));
            }
            return Ok(Some(format!(
                "{prefix_t}{nl}{nl}{block}{nl}{nl}{after_nl}{nl}"
            )));
        }
    }
    Ok(Some(format!("{person_nl}{nl}{nl}{block}{nl}")))
}

/// Returns `Some(updated_claude_md)` when `CLAUDE.md` needs `@AGENTS.md` created or appended.
pub(super) fn render_claude_import(existing: Option<&str>) -> Option<String> {
    let Some(text) = existing else {
        return Some(format!("{CLAUDE_IMPORT}\n"));
    };
    let mut has_import = false;
    for_each_unfenced_line(text, |_, line| {
        let trimmed = line.trim();
        if trimmed == CLAUDE_IMPORT || trimmed == CLAUDE_DOT_IMPORT {
            has_import = true;
        }
    });
    if has_import {
        return None;
    }
    let nl = if uses_crlf(text) { "\r\n" } else { "\n" };
    if text.trim().is_empty() {
        return Some(format!("{CLAUDE_IMPORT}{nl}"));
    }
    if text.ends_with("\r\n\r\n") || text.ends_with("\n\n") {
        Some(format!("{text}{CLAUDE_IMPORT}{nl}"))
    } else if text.ends_with("\r\n") || text.ends_with('\n') {
        Some(format!("{text}{nl}{CLAUDE_IMPORT}{nl}"))
    } else {
        Some(format!("{text}{nl}{nl}{CLAUDE_IMPORT}{nl}"))
    }
}
