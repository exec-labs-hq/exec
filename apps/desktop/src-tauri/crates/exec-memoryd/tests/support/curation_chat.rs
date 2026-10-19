#![allow(dead_code, unused_imports)]
//! A real chat ingested and swept into one queued curation attempt.

use chrono::Utc;
use exec_memory_protocol::{ChatProcessing, CurationStep, JudgeError, StageResult};
use exec_memoryd::curation::{curation_next, curation_report, sweep_once, CurationGates};
use exec_memoryd::ingest::{envelope::IngestEventEnvelope, pipeline::ingest_single_event};
use rusqlite::Connection;

#[path = "memory_v2.rs"]
mod memory_v2;
pub use memory_v2::{configure, migrated_database, TestDatabase};

/// Six messages that pass the free filter, so one sweep queues the chat.
pub fn seed(conn: &mut Connection, now: i64) {
    let project = memory_v2::project(conn, "controls").project_id;
    for (sequence, content) in [
        "Please fix the build",
        "Investigating the failure",
        "error: build failed",
        "Retrying with a fix",
        "passed",
        "Verified the fix",
    ]
    .into_iter()
    .enumerate()
    {
        let is_tool = sequence == 2 || sequence == 4;
        ingest_single_event(
            conn,
            &IngestEventEnvelope {
                harness_id: "codex".into(),
                native_session_id: "controls".into(),
                logical_key: format!("event-{sequence}"),
                event_kind: "message".into(),
                sequence: sequence as i64,
                occurred_at: now - 1_000,
                role: Some(
                    if sequence == 0 {
                        "user"
                    } else if is_tool {
                        "tool"
                    } else {
                        "agent"
                    }
                    .into(),
                ),
                tool_name: is_tool.then(|| "cargo".into()),
                content: Some(content.into()),
                result_summary: None,
                metadata: None,
                workspace_root: None,
                project_id: Some(project.clone()),
                outcome: None,
            },
            None,
            "user",
        )
        .unwrap();
    }
    assert_eq!(sweep_once(conn, now).unwrap(), 1);
}

pub fn trajectory_id(conn: &Connection) -> String {
    conn.query_row("SELECT id FROM trajectories", [], |row| row.get(0))
        .unwrap()
}

/// Leases the queued attempt and reports a judge failure with `code`.
pub fn fail(conn: &mut Connection, gates: &CurationGates, code: &str) -> String {
    let CurationStep::Judge {
        job_id,
        stage,
        report_token,
        ..
    } = curation_next(conn, gates, Some("test-model")).unwrap()
    else {
        panic!("expected a check")
    };
    curation_report(
        conn,
        gates,
        &job_id,
        stage,
        &report_token,
        StageResult::Judge(Err(JudgeError::Invalid(code.into()))),
    )
    .unwrap();
    job_id
}

/// Adds a message so the chat no longer matches what earlier attempts saw.
pub fn add_message(conn: &Connection) {
    conn.execute(
        "UPDATE trajectory_events SET revision_hash = 'changed' WHERE logical_key = 'event-5'",
        [],
    )
    .unwrap();
}

/// A new message arriving through the normal ingest path, which is what releases a hold.
pub fn new_message(conn: &mut Connection, trajectory_id: &str) {
    exec_memoryd::db::queries_trajectory::insert_trajectory_event(
        conn,
        trajectory_id,
        "event-6",
        "revision",
        6,
        1,
        "message",
        Some("user"),
        None,
        Some("one more message"),
        None,
        "hash",
        false,
        true,
    )
    .unwrap();
}

/// A migrated database holding one seeded chat with its queued attempt, its id and the time it was seeded.
pub fn seeded() -> (TestDatabase, String, i64) {
    let mut conn = migrated_database();
    let now = Utc::now().timestamp();
    seed(&mut conn, now);
    let id = trajectory_id(&conn);
    (conn, id, now)
}

/// The chat's processing state, read the way a screen reads it.
pub fn status(conn: &Connection, id: &str) -> ChatProcessing {
    exec_memoryd::processing::for_ids(conn, &[id.to_string()], Utc::now().timestamp())
        .unwrap()
        .remove(0)
}

pub fn job_status(conn: &Connection, job: &str) -> String {
    conn.query_row("SELECT status FROM sync_queue WHERE id = ?1", [job], |r| {
        r.get(0)
    })
    .unwrap()
}
