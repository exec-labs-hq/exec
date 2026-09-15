use super::types::MAX_NOTE_SCALARS;
use super::DeclaredStatus;

fn valid_note(raw: &str) -> Result<Option<String>, &'static str> {
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.chars().any(|c| c.is_control()) {
        return Err("note_has_control_characters");
    }
    if raw.chars().count() > MAX_NOTE_SCALARS {
        return Err("note_too_long");
    }
    Ok(Some(raw.to_string()))
}

fn marker_task_id(line: &str) -> Option<String> {
    let inner = line.strip_prefix("<!--")?.strip_suffix("-->")?.trim();
    let id = inner.strip_prefix("exec:task=")?;
    let valid = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    valid.then(|| id.to_string())
}

/// Parse the bounded untrusted declaration into its explicit state.
pub fn parse_declaration(
    bytes: &[u8],
) -> Result<(String, DeclaredStatus, Option<String>), &'static str> {
    if bytes.is_empty() {
        return Err("empty");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "not_text")?;

    let mut exec_task_id: Option<String> = None;
    let mut status: Option<DeclaredStatus> = None;
    let mut note: Option<String> = None;

    for line in text.lines() {
        let line = line.trim();
        if let Some(id) = marker_task_id(line) {
            if exec_task_id.is_some() {
                return Err("duplicate_task_marker");
            }
            exec_task_id = Some(id);
            continue;
        }
        if let Some(value) = strip_field(line, "status") {
            if status.is_some() {
                return Err("duplicate_status");
            }
            status = Some(match value.to_ascii_lowercase().as_str() {
                "working" => DeclaredStatus::Working,
                "blocked" => DeclaredStatus::Blocked,
                _ => return Err("unknown_status"),
            });
            continue;
        }
        if let Some(value) = strip_field(line, "note") {
            if note.is_some() {
                return Err("duplicate_note");
            }
            note = valid_note(value)?;
            if note.is_none() {
                note = Some(String::new());
            }
        }
    }

    let Some(exec_task_id) = exec_task_id else {
        return Err("no_task_marker");
    };
    let Some(status) = status else {
        return Err("no_status");
    };
    Ok((exec_task_id, status, note.filter(|value| !value.is_empty())))
}

fn strip_field<'a>(line: &'a str, field: &str) -> Option<&'a str> {
    let (head, tail) = line.split_once(':')?;
    head.trim().eq_ignore_ascii_case(field).then(|| tail.trim())
}
