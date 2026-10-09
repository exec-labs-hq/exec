//! L3 scope binding and L4 lesson-writer hand-off.

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, CurationStep};
use rusqlite::Connection;
use serde_json::{json, Value};

use super::checkpoint::{self, Checkpoint};
use super::gates::CurationGates;
use super::{report_token, story, tagging, writer_request};

pub const L4: &str = "l4";

pub fn advance_l3(
    conn: &mut Connection,
    job_id: &str,
    trajectory_id: &str,
    fingerprint: &str,
    checkpoint: Option<&Checkpoint>,
) -> Result<(), MemoryProtocolError> {
    let mut data = checkpoint
        .map(|checkpoint| checkpoint.data.clone())
        .ok_or_else(|| {
            MemoryProtocolError::InvalidRequest("Missing curation L3 checkpoint".into())
        })?;
    let scope = data
        .pointer("/triage/scope")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let (scope_kind, scope_id) = match scope {
        "everywhere" | "project" => match project_scope(conn, trajectory_id)? {
            Some(project_id) => ("project", Some(project_id)),
            None if scope == "everywhere" => ("user_global", None),
            None => {
                return checkpoint::finish_terminal(
                    conn,
                    job_id,
                    json!({ "triage": data, "gate_reason": "missing_project_scope" }),
                    Utc::now().timestamp(),
                );
            }
        },
        _ => {
            return checkpoint::finish_terminal(
                conn,
                job_id,
                json!({ "triage": data, "gate_reason": "invalid_scope" }),
                Utc::now().timestamp(),
            )
        }
    };
    // Background lessons belong to the project that supplied their evidence.
    // Keep the classifier's original scope hint in data.triage for review.
    let mut story = story::build_story(&tagging::load_events(conn, trajectory_id)?);
    let story_map = story
        .as_object_mut()
        .expect("story packs are always objects");
    story_map.insert("scope_kind".into(), Value::String(scope_kind.into()));
    story_map.insert(
        "scope_id".into(),
        scope_id.map_or(Value::Null, Value::String),
    );
    data.as_object_mut()
        .expect("checkpoint data is always an object")
        .insert("story".into(), story);
    let tx = conn.savepoint().map_err(internal)?;
    checkpoint::save(&tx, job_id, fingerprint, L4, &data)?;
    checkpoint::requeue(&tx, job_id, L4, &data)?;
    tx.commit().map_err(internal)
}

pub fn request_l4(
    conn: &mut Connection,
    gates: &CurationGates,
    job_id: &str,
    checkpoint: Option<&Checkpoint>,
) -> Result<CurationStep, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    if !gates.writer_open(now) {
        crate::queue::lifecycle::set_blocked(
            conn,
            job_id,
            gates.writer_reason().code(),
            gates.writer_until(),
        )?;
        return Ok(CurationStep::Idle { retry_in_ms: 250 });
    }
    let Some(story) = checkpoint
        .and_then(|value| value.data.get("story"))
        .cloned()
    else {
        return invalid_stage(conn, job_id);
    };
    let settings = crate::db::queries_settings::get_settings(conn)?;
    let Some(request) = writer_request::build(conn, job_id.into(), story, &settings)? else {
        crate::queue::lifecycle::set_blocked(
            conn,
            job_id,
            "no_writer",
            gates.writer_failed(now, None),
        )?;
        return Ok(CurationStep::Idle { retry_in_ms: 250 });
    };
    if !crate::db::queries_judgment::try_reserve_writer_run(conn, settings.lessons_per_day)? {
        crate::queue::lifecycle::set_blocked(
            conn,
            job_id,
            "lesson_limit",
            crate::db::queries_judgment::next_local_midnight(),
        )?;
        return Ok(CurationStep::Idle { retry_in_ms: 250 });
    }
    Ok(CurationStep::Write {
        job_id: job_id.into(),
        report_token: report_token::issue(conn, job_id)?,
        request,
    })
}

fn project_scope(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<Option<String>, MemoryProtocolError> {
    let project_id: Option<String> = conn
        .query_row(
            "SELECT project_id FROM trajectories WHERE id = ?1",
            [trajectory_id],
            |row| row.get(0),
        )
        .map_err(internal)?;
    Ok(project_id.filter(|id| !id.is_empty()))
}

fn invalid_stage(conn: &Connection, job_id: &str) -> Result<CurationStep, MemoryProtocolError> {
    conn.execute(
        "UPDATE sync_queue SET status = 'failed', diagnostic_code = 'invalid_curation_stage',
                lease_owner = NULL, lease_expiry = NULL, updated_at = unixepoch() WHERE id = ?1",
        [job_id],
    )
    .map_err(internal)?;
    Ok(CurationStep::Idle { retry_in_ms: 250 })
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
