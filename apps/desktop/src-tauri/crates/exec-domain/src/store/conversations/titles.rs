use std::io::Read;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use unicode_segmentation::UnicodeSegmentation;

use crate::store::Store;

pub const DERIVED_TITLE_LIMIT: usize = 48;
const USER_TITLE_LIMIT: usize = 48;
const DERIVED_TITLE_WORD_BREAK_FLOOR: usize = DERIVED_TITLE_LIMIT * 3 / 5;
const ATTACHMENT_TITLE_READ_LIMIT: usize = 512;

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
    let text = strip_attachment_preamble(text);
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

/// Read up to 512 bytes from a pasted text attachment file and derive a conversation title.
pub fn derive_title_from_text_file(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut buffer = [0u8; ATTACHMENT_TITLE_READ_LIMIT];
    let bytes_read = file
        .take(ATTACHMENT_TITLE_READ_LIMIT as u64)
        .read(&mut buffer)
        .ok()?;
    if bytes_read == 0 {
        return None;
    }
    let slice = &buffer[..bytes_read];
    let text = match std::str::from_utf8(slice) {
        Ok(valid) => valid,
        Err(error) => std::str::from_utf8(&slice[..error.valid_up_to()]).ok()?,
    };
    derive_conversation_title(text)
}

/// Heal any stored `conversations.title` or `threads.title` that recorded an
/// `"Attached ..."` or `"New chat"` placeholder instead of the actual content.
pub fn heal_attached_placeholder_titles(connection: &Connection) -> rusqlite::Result<()> {
    let stale_conversations: Vec<String> = connection
        .prepare(
            "SELECT id FROM conversations \
             WHERE deleted_at IS NULL AND title_source <> 'user' AND (title LIKE 'Attached %' OR title = 'New chat')",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;

    for conversation_id in stale_conversations {
        let from_item: Option<String> = connection
            .query_row(
                "SELECT text_content FROM conversation_items \
                 WHERE conversation_id = ?1 AND deleted_at IS NULL AND kind = 'user_message' \
                   AND text_content IS NOT NULL AND text_content <> '' \
                 ORDER BY sequence ASC LIMIT 1",
                params![conversation_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .and_then(|text| derive_conversation_title(&text));

        let from_artifact: Option<String> = if from_item.is_none() {
            let paths: Vec<String> = connection
                .prepare(
                    "SELECT storage_path FROM artifact_objects \
                     WHERE conversation_id = ?1 AND media_type LIKE 'text/%' \
                     ORDER BY created_at ASC, rowid ASC LIMIT 3",
                )?
                .query_map(params![conversation_id], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            paths
                .iter()
                .find_map(|path| derive_title_from_text_file(Path::new(path)))
        } else {
            None
        };

        let from_run_brief: Option<String> = if from_item.is_none() && from_artifact.is_none() {
            connection
                .query_row(
                    "SELECT brief_snapshot FROM runs \
                     WHERE parent_conversation_id = ?1 AND brief_snapshot <> '' \
                       AND brief_snapshot <> 'New chat' AND brief_snapshot NOT LIKE 'Attached %' \
                     ORDER BY created_at_ms ASC LIMIT 1",
                    params![conversation_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .and_then(|brief| derive_conversation_title(&brief))
        } else {
            None
        };

        if let Some(repaired) = from_item.or(from_artifact).or(from_run_brief) {
            connection.execute(
                "UPDATE conversations SET title = ?1 WHERE id = ?2",
                params![repaired, conversation_id],
            )?;
        }
    }

    let threads_to_check: Vec<(String, String)> = connection
        .prepare("SELECT id, title FROM threads WHERE deleted_at IS NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;

    for (thread_id, current_title) in threads_to_check {
        let trimmed = current_title.trim();
        let is_attached = trimmed.starts_with("Attached ");
        if !is_attached && trimmed.split_whitespace().count() > 4 {
            continue;
        }
        let candidate: Option<String> = connection
            .query_row(
                "SELECT title FROM conversations \
                 WHERE thread_id = ?1 AND deleted_at IS NULL \
                   AND title NOT LIKE 'Attached %' AND title <> 'New chat' \
                 ORDER BY created_at ASC LIMIT 1",
                params![thread_id],
                |row| row.get(0),
            )
            .optional()?;
        let next = match candidate {
            Some(ref conv)
                if is_attached
                    || (conv.len() > trimmed.len()
                        && conv
                            .to_ascii_lowercase()
                            .starts_with(&trimmed.to_ascii_lowercase())) =>
            {
                Some(conv.clone())
            }
            None if is_attached => Some(String::new()),
            _ => None,
        };
        if let Some(next_title) = next {
            connection.execute(
                "UPDATE threads SET title = ?1 WHERE id = ?2",
                params![next_title, thread_id],
            )?;
        }
    }

    Ok(())
}

fn strip_attachment_preamble(text: &str) -> &str {
    let trimmed = text.trim_start();
    let Some(rest) = trimmed.strip_prefix("Attached ") else {
        return text;
    };
    let line_end = rest.find('\n').unwrap_or(rest.len());
    let first_line = rest[..line_end].trim_end_matches('\r');
    let Some((header_kind, after_colon)) = first_line.split_once(':') else {
        return text;
    };
    let header_lower = header_kind.trim().to_ascii_lowercase();
    if !header_lower.ends_with("file") && !header_lower.ends_with("files") {
        return text;
    }

    if line_end == rest.len() {
        let candidate = after_colon.trim();
        return if is_pasted_placeholder_name(candidate) {
            ""
        } else {
            file_basename(candidate)
        };
    }

    let body = &rest[line_end + 1..];
    if let Some(inline_pasted) = strip_inline_pasted_heading(body) {
        return inline_pasted;
    }
    if let Some((attachments_block, prompt)) = split_blank_line(body) {
        let prompt_trimmed = prompt.trim();
        if !prompt_trimmed.is_empty() {
            return prompt_trimmed;
        }
        return first_non_pasted_attachment(attachments_block);
    }
    first_non_pasted_attachment(body)
}

fn strip_inline_pasted_heading(body: &str) -> Option<&str> {
    let trimmed = body.trim_start();
    let rest = trimmed.strip_prefix("Pasted text.txt:")?;
    let content = rest.trim();
    (!content.is_empty()).then_some(content)
}

fn split_blank_line(value: &str) -> Option<(&str, &str)> {
    if let Some(idx) = value.find("\n\n") {
        return Some((&value[..idx], &value[idx + 2..]));
    }
    if let Some(idx) = value.find("\r\n\r\n") {
        return Some((&value[..idx], &value[idx + 4..]));
    }
    None
}

fn first_non_pasted_attachment(block: &str) -> &str {
    for raw_line in block.lines() {
        let line = raw_line.trim();
        if line.is_empty() || is_pasted_placeholder_name(line) {
            continue;
        }
        return file_basename(line);
    }
    ""
}

fn is_pasted_placeholder_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "pasted text.txt"
        || lower == "pasted-text.txt"
        || lower == "pasted text"
        || lower == "pasted"
        || lower.ends_with("/pasted-text.txt")
        || lower.ends_with("\\pasted-text.txt")
}

fn file_basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path).trim()
}

/// The prefix of `value` holding at most `count` grapheme clusters.
fn take_graphemes(value: &str, count: usize) -> &str {
    match value.grapheme_indices(true).nth(count) {
        Some((index, _)) => &value[..index],
        None => value,
    }
}
