use unicode_segmentation::UnicodeSegmentation;

use crate::store::Store;

pub const DERIVED_TITLE_LIMIT: usize = 48;
const USER_TITLE_LIMIT: usize = 48;
const DERIVED_TITLE_WORD_BREAK_FLOOR: usize = DERIVED_TITLE_LIMIT * 3 / 5;

impl Store {
    pub fn user_conversation_title(value: &str) -> Option<String> {
        let title = value.trim();
        (!title.is_empty()
            && !title.chars().any(char::is_control)
            && title.graphemes(true).count() <= USER_TITLE_LIMIT)
            .then(|| title.to_owned())
    }
}

/// Derive a bounded, Unicode-safe title from the first committed user task.
///
/// Returns `None` when the task carries no title-worthy text, so a conversation
/// keeps its placeholder instead of gaining an empty or whitespace-only name.
///
/// Length is measured and cut in grapheme clusters, which is what a person
/// perceives as one character. Cutting on code points would split a flag, a
/// family emoji, or an accented letter. The ellipsis a truncation adds is
/// counted inside [`DERIVED_TITLE_LIMIT`], and a word boundary is preferred
/// when one exists close enough to the cut.
pub fn derive_conversation_title(text: &str) -> Option<String> {
    // Normalize before measuring, and stop one grapheme past the budget: that
    // is all the evidence truncation needs, so a megabyte-long task is never
    // copied in full to derive a title.
    let mut normalized = String::new();
    let mut length = 0usize;
    let mut pending_space = false;
    for grapheme in text.graphemes(true) {
        if grapheme
            .chars()
            .all(|c| c.is_whitespace() || c.is_control())
        {
            // Control characters would render as invisible garbage in a label.
            pending_space = !normalized.is_empty();
            continue;
        }
        if pending_space {
            normalized.push(' ');
            length += 1;
            pending_space = false;
        }
        normalized.push_str(grapheme);
        length += 1;
        if length > DERIVED_TITLE_LIMIT {
            break;
        }
    }
    if normalized.is_empty() {
        return None;
    }
    if length <= DERIVED_TITLE_LIMIT {
        return Some(normalized);
    }

    // One grapheme of the budget belongs to the ellipsis.
    let head = take_graphemes(&normalized, DERIVED_TITLE_LIMIT - 1);
    let head = match head.rfind(' ') {
        Some(space) if head[..space].graphemes(true).count() >= DERIVED_TITLE_WORD_BREAK_FLOOR => {
            &head[..space]
        }
        _ => head,
    };
    let head = head.trim_end();
    if head.is_empty() {
        return None;
    }
    Some(format!("{head}\u{2026}"))
}

/// The prefix of `value` holding at most `count` grapheme clusters.
fn take_graphemes(value: &str, count: usize) -> &str {
    match value.grapheme_indices(true).nth(count) {
        Some((index, _)) => &value[..index],
        None => value,
    }
}
