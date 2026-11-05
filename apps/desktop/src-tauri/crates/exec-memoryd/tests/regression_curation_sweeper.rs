//! T10: completion hints only accelerate chats that have been quiet long enough.

use chrono::Utc;
use exec_memoryd::curation::{mark_completed, sweep_once};
use exec_memoryd::ingest::envelope::IngestEventEnvelope;
use exec_memoryd::ingest::pipeline::ingest_single_event;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn completion_hint_enqueues_a_quiet_high_signal_chat_without_waiting_for_idle_timeout() {
    let mut conn = memory_v2::migrated_database();
    let proj_sweep = memory_v2::project(&conn, "proj_sweep").project_id;
    let now = Utc::now().timestamp();
    let contents = [
        ("user", None, "Please fix the build"),
        ("agent", None, "I will investigate"),
        ("tool", Some("cargo"), "error: failed to compile"),
        ("agent", None, "Retrying with the missing dependency"),
        ("tool", Some("cargo"), "passed"),
        ("agent", None, "outcome=success"),
    ];
    for (sequence, (role, tool_name, content)) in contents.into_iter().enumerate() {
        ingest_single_event(
            &mut conn,
            &IngestEventEnvelope {
                harness_id: "codex".into(),
                native_session_id: "sweep-session".into(),
                logical_key: format!("event-{sequence}"),
                event_kind: "tool_result".into(),
                sequence: sequence as i64,
                occurred_at: now - 121,
                role: Some(role.into()),
                tool_name: tool_name.map(str::to_string),
                content: Some(content.into()),
                result_summary: None,
                metadata: None,
                workspace_root: None,
                project_id: Some(proj_sweep.as_str().into()),
                outcome: None,
            },
            None,
            "user",
        )
        .unwrap();
    }

    assert_eq!(
        mark_completed(
            &mut conn,
            "codex",
            Some("sweep-session"),
            Some(proj_sweep.as_str()),
            now * 1000
        )
        .unwrap(),
        1
    );
    assert_eq!(sweep_once(&mut conn, now).unwrap(), 1);
    let (status, priority): (String, i64) = conn
        .query_row(
            "SELECT status, priority FROM sync_queue WHERE work_kind = 'curate_trajectory'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, "queued");
    assert!(priority >= 2);
}

#[test]
fn project_only_completion_hint_skips_ambiguous_active_trajectories() {
    let mut conn = memory_v2::migrated_database();
    let proj_sweep = memory_v2::project(&conn, "proj_sweep").project_id;
    let now = Utc::now().timestamp();
    for session in ["first-session", "second-session"] {
        ingest_single_event(
            &mut conn,
            &IngestEventEnvelope {
                harness_id: "codex".into(),
                native_session_id: session.into(),
                logical_key: format!("{session}-event"),
                event_kind: "message".into(),
                sequence: 1,
                occurred_at: now - 30,
                role: Some("agent".into()),
                tool_name: None,
                content: Some("Still working".into()),
                result_summary: None,
                metadata: None,
                workspace_root: None,
                project_id: Some(proj_sweep.as_str().into()),
                outcome: None,
            },
            None,
            "user",
        )
        .unwrap();
    }

    assert_eq!(
        mark_completed(
            &mut conn,
            "codex",
            None,
            Some(proj_sweep.as_str()),
            now * 1000
        )
        .unwrap(),
        0,
        "a terminal slot never identifies which of multiple project chats completed"
    );
    let hinted: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM trajectories WHERE completed_hint_at IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(hinted, 0);
}

fn say(
    conn: &mut rusqlite::Connection,
    project: &str,
    sequence: i64,
    role: &str,
    text: &str,
    at: i64,
) {
    ingest_single_event(
        conn,
        &IngestEventEnvelope {
            harness_id: "codex".into(),
            native_session_id: "asked-session".into(),
            logical_key: format!("event-{sequence}"),
            event_kind: "message".into(),
            sequence,
            occurred_at: at,
            role: Some(role.into()),
            tool_name: None,
            content: Some(text.into()),
            result_summary: None,
            metadata: None,
            workspace_root: None,
            project_id: Some(project.into()),
            outcome: None,
        },
        None,
        "user",
    )
    .unwrap();
}

#[test]
fn a_chat_the_free_filter_turned_away_is_looked_at_again_when_the_person_asks_to_remember() {
    let mut conn = memory_v2::migrated_database();
    let project = memory_v2::project(&conn, "proj_asked").project_id;
    let start = Utc::now().timestamp() - 10_000;
    say(&mut conn, &project, 0, "user", "hello", start);
    say(&mut conn, &project, 1, "agent", "hi", start);
    // Idle long enough, but too small and with no ask: turned away for free.
    assert_eq!(sweep_once(&mut conn, start + 1_000).unwrap(), 0);

    say(
        &mut conn,
        &project,
        2,
        "user",
        "Remember that we use pnpm here",
        start + 1_100,
    );
    say(&mut conn, &project, 3, "agent", "Noted", start + 1_100);
    // Minutes later, not an hour and not six new messages.
    assert_eq!(sweep_once(&mut conn, start + 2_200).unwrap(), 1);
}
