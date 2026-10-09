//! Validate writer reports against trusted trajectory and L3-bound story scope.

use exec_memory_protocol::{MemoryDraft, MemoryProtocolError, MemoryScopeKind};
use rusqlite::Connection;

use super::checkpoint;

pub(super) fn validate(
    conn: &Connection,
    job_id: &str,
    trajectory_id: &str,
    draft: &MemoryDraft,
) -> Result<(), MemoryProtocolError> {
    let project_id: Option<String> = conn
        .query_row(
            "SELECT project_id FROM trajectories WHERE id = ?1",
            [trajectory_id],
            |row| row.get(0),
        )
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    let project_id = project_id.filter(|id| !id.is_empty());
    let expected_kind = if project_id.is_some() {
        MemoryScopeKind::Project
    } else {
        MemoryScopeKind::UserGlobal
    };
    let checkpoint = checkpoint::load(conn, job_id)?
        .ok_or_else(|| invalid("Writer lesson has no bound story scope"))?;
    let story = checkpoint
        .data
        .get("story")
        .ok_or_else(|| invalid("Writer lesson has no bound story scope"))?;
    let story_kind: MemoryScopeKind =
        serde_json::from_value(story.get("scope_kind").cloned().unwrap_or_default())
            .map_err(|_| invalid("Writer story has no valid scope"))?;
    let story_id = match story.get("scope_id") {
        Some(serde_json::Value::String(id)) => Some(id.as_str()),
        Some(serde_json::Value::Null) | None => None,
        _ => return Err(invalid("Writer story has no valid scope")),
    };
    if story_kind != expected_kind || story_id != project_id.as_deref() {
        return Err(invalid(
            "Writer story scope does not match its source project",
        ));
    }
    if draft.scope_kind != expected_kind || draft.scope_id.as_deref() != story_id {
        return Err(invalid("Writer lesson scope must match its bound story"));
    }
    Ok(())
}

fn invalid(message: &str) -> MemoryProtocolError {
    MemoryProtocolError::InvalidRequest(message.into())
}
