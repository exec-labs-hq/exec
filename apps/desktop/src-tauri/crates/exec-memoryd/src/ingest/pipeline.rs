//! Ingestion pipeline executing redaction, hashing, deduplication, and persistence.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;

use super::dedupe::is_event_duplicate;
use super::envelope::IngestEventEnvelope;
use super::metadata::sanitize as sanitize_metadata;
use super::normalize::{
    compute_content_hash, compute_revision_hash, compute_workspace_hash, normalize_harness_id,
};
use super::redact::scrub_secrets;
use crate::db::queries_trajectory::{
    insert_or_get_trajectory, insert_trajectory_event, update_trajectory_outcome,
};

pub fn ingest_single_event(
    conn: &mut Connection,
    ev: &IngestEventEnvelope,
    home_dir: Option<&str>,
    os_user: &str,
) -> Result<Option<String>, MemoryProtocolError> {
    let harness_id = normalize_harness_id(&ev.harness_id)?;
    if let Some(workspace) = ev.workspace_root.as_deref() {
        if let Some(root) = crate::scope::checkout_root_for_path(std::path::Path::new(workspace)) {
            if let Some(project_id) = crate::scope::resolve_memory_scope(workspace) {
                crate::projects::upsert_project(
                    conn,
                    &project_id,
                    &crate::projects::display_name_from_workspace(Some(workspace)),
                )?;
                crate::projects::register_project_root(conn, &project_id, &root.to_string_lossy())?;
            }
        }
    }
    let ws_hash = compute_workspace_hash(ev.workspace_root.as_deref());

    // Scrub secrets & relativize paths
    let retained_content = ev.content.as_deref().or(ev.result_summary.as_deref());
    let (redacted_content, was_truncated) = if let Some(raw) = retained_content {
        let res = scrub_secrets(raw, home_dir, ev.workspace_root.as_deref());
        (Some(res.content), res.was_truncated)
    } else {
        (None, false)
    };

    let content_hash = compute_content_hash(redacted_content.as_deref());
    let meta_str = ev
        .metadata
        .as_ref()
        .and_then(|metadata| sanitize_metadata(metadata, home_dir, ev.workspace_root.as_deref()));
    let revision_hash = compute_revision_hash(
        &ev.logical_key,
        ev.sequence,
        ev.occurred_at,
        &ev.event_kind,
        ev.role.as_deref(),
        ev.tool_name.as_deref(),
        &content_hash,
        meta_str.as_deref(),
        ev.outcome.as_deref(),
        was_truncated,
    );

    let title = format!("{harness_id} session {}", ev.native_session_id);
    let traj = insert_or_get_trajectory(
        conn,
        os_user,
        harness_id,
        &ev.native_session_id,
        ev.project_id.as_deref(),
        &ws_hash,
        ev.occurred_at,
        "full_auto",
        &title,
    )?;

    if is_event_duplicate(conn, &traj.id, &ev.logical_key, &revision_hash)? {
        return Ok(None);
    }

    let event_id = insert_trajectory_event(
        conn,
        &traj.id,
        &ev.logical_key,
        &revision_hash,
        ev.sequence as u32,
        ev.occurred_at,
        &ev.event_kind,
        ev.role.as_deref(),
        ev.tool_name.as_deref(),
        redacted_content.as_deref(),
        meta_str.as_deref(),
        &content_hash,
        was_truncated,
        true,
    )?;

    let last_event_at = normalize_seconds(ev.occurred_at);
    conn.execute(
        "UPDATE trajectories SET last_event_at = MAX(COALESCE(last_event_at, 0), ?1) WHERE id = ?2",
        rusqlite::params![last_event_at, traj.id],
    )
    .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;

    if let Some(ref outcome) = ev.outcome {
        let _ = update_trajectory_outcome(conn, &traj.id, outcome, ev.occurred_at);
    }

    Ok(Some(event_id))
}

fn normalize_seconds(value: i64) -> i64 {
    if value > 100_000_000_000 {
        value / 1000
    } else {
        value
    }
}
