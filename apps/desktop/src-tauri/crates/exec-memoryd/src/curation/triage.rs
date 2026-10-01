//! Redacted, bounded L1 projection and request construction.

use std::collections::BTreeSet;

use exec_memory_protocol::{errors::MemoryProtocolError, JudgeRequest};
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::judge::{
    rubrics,
    thresholds::{PROJECTION_HEAD, PROJECTION_TAIL},
};

const EVENT_TEXT_MAX_CHARS: usize = 1_200;
type ProjectionEvent = (String, Option<String>, Option<String>, Option<String>);

/// Builds the L1 request from a projection that cannot grow with the chat.
pub fn request(
    conn: &Connection,
    trajectory_id: &str,
    model: &str,
) -> Result<JudgeRequest, MemoryProtocolError> {
    let events = projection(conn, trajectory_id)?;
    let labels = known_labels(conn)?;
    Ok(rubrics::triage(
        json!({ "trajectory_id": trajectory_id, "events": events }),
        &labels,
        model,
    ))
}

fn projection(conn: &Connection, trajectory_id: &str) -> Result<Vec<Value>, MemoryProtocolError> {
    let count = active_event_count(conn, trajectory_id)?;
    let head = projection_slice(conn, trajectory_id, PROJECTION_HEAD, false)?;
    let tail_limit = PROJECTION_TAIL.min(count.saturating_sub(head.len()));
    let mut tail = projection_slice(conn, trajectory_id, tail_limit, true)?;
    tail.reverse();

    let omit = count.saturating_sub(head.len() + tail.len());
    let mut result = head.iter().map(event_json).collect::<Vec<_>>();
    if omit > 0 {
        result.push(json!({ "omitted_events": omit }));
    }
    result.extend(tail.iter().map(event_json));
    Ok(result)
}

fn active_event_count(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<usize, MemoryProtocolError> {
    conn.query_row(
        "SELECT COUNT(*) FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1",
        [trajectory_id],
        |row| row.get(0),
    )
    .map_err(internal)
}

fn projection_slice(
    conn: &Connection,
    trajectory_id: &str,
    limit: usize,
    descending: bool,
) -> Result<Vec<ProjectionEvent>, MemoryProtocolError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let query = if descending {
        "SELECT id, role, tool_name, content_redacted FROM trajectory_events
         WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence DESC, id DESC LIMIT ?2"
    } else {
        "SELECT id, role, tool_name, content_redacted FROM trajectory_events
         WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence ASC, id ASC LIMIT ?2"
    };
    let mut statement = conn.prepare(query).map_err(internal)?;
    let events = statement
        .query_map((trajectory_id, limit), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(events)
}

fn event_json(event: &ProjectionEvent) -> Value {
    json!({
        "id": event.0,
        "role": event.1,
        "tool": event.2,
        "text": clip_chars(event.3.as_deref().unwrap_or_default(), EVENT_TEXT_MAX_CHARS),
    })
}

fn known_labels(conn: &Connection) -> Result<Vec<String>, MemoryProtocolError> {
    let mut statement = conn
        .prepare("SELECT labels FROM memories WHERE status = 'active' AND trim(labels) != ''")
        .map_err(internal)?;
    let mut labels = BTreeSet::new();
    for labels_value in statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(internal)?
    {
        for label in labels_value.map_err(internal)?.split_whitespace() {
            labels.insert(label.to_string());
            if labels.len() == 30 {
                return Ok(labels.into_iter().collect());
            }
        }
    }
    Ok(labels.into_iter().collect())
}

fn clip_chars(value: &str, maximum: usize) -> &str {
    value
        .char_indices()
        .nth(maximum)
        .map(|(index, _)| &value[..index])
        .unwrap_or(value)
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::clip_chars;

    #[test]
    fn clipping_never_splits_utf8() {
        assert_eq!(clip_chars("aéz", 2), "aé");
    }
}
