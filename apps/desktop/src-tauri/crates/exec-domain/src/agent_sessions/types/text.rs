use super::MAX_TITLE_CHARS;

// ---------------------------------------------------------------------------
// Display text
// ---------------------------------------------------------------------------

/// Make provider-authored text safe to render in a list row.
///
/// Titles come from files Exec does not own and did not validate. Left alone
/// they can carry ANSI escapes, newlines that break row geometry, and bidi
/// overrides that reorder the text around them - which is how one row can be
/// made to look like another. Everything outside a conservative set is dropped,
/// the result is length-capped, and an empty result is treated as no title.
pub fn sanitize_display_text(raw: &str) -> Option<String> {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_TITLE_CHARS * 4));
    let mut chars = 0usize;
    for character in raw.chars() {
        if chars >= MAX_TITLE_CHARS {
            cleaned.push('\u{2026}');
            break;
        }
        let dropped = character.is_control()
            // Bidirectional overrides and isolates.
            || matches!(character, '\u{200E}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
            // Zero-width and other invisible formatting.
            || matches!(character, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')
            // Unassigned private use, which renders as a box or worse.
            || matches!(character, '\u{E000}'..='\u{F8FF}');
        if dropped {
            continue;
        }
        cleaned.push(character);
        chars += 1;
    }
    let trimmed = cleaned.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// What a session is called when its provider recorded no title and it opened
/// with nothing quotable.
///
/// A name, not a category. "Codex session" repeated down a rail identifies
/// nothing and cannot be told apart, searched for, or referred to out loud. The
/// session's own id is the one unique thing every provider guarantees, so a
/// short, stable prefix of it becomes the name: `Codex 01a07bc0e1a2`. That is also
/// what the vendors' own pickers show, so it matches what a person sees when
/// they run `codex resume` themselves.
///
/// Deliberately a prefix. A full UUID is not a name, and twelve characters
/// distinguish sessions created in the same burst - time-ordered ids share
/// their first eight - while staying short enough to read in a narrow rail.
pub fn fallback_title(display_name: &str, native_session_id: &str) -> String {
    let short: String = native_session_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(SHORT_SESSION_ID_CHARS)
        .collect();
    if short.is_empty() {
        return format!("{display_name} session");
    }
    format!("{display_name} {short}")
}

/// Characters of a provider session id used to name an untitled session.
const SHORT_SESSION_ID_CHARS: usize = 12;
