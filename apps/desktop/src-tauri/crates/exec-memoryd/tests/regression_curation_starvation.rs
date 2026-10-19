//! The sweep looks at a bounded number of chats at a time, so chats that cannot change
//! must never fill that window. Otherwise older unprocessed chats wait forever.
use chrono::Utc;
use exec_memoryd::curation::sweep_once;
use rusqlite::{params, Connection};

#[path = "support/curation_chat.rs"]
mod chat;

const WINDOW: i64 = 200;

/// A chat judged after its last message, which nothing will ever re-run.
fn settled_chat(conn: &Connection, index: i64, now: i64) {
    conn.execute(
        "INSERT INTO trajectories(id,os_user_namespace,harness_id,native_session_id,
         workspace_path_hash,started_at,outcome,coverage,title,last_event_at,
         judged_at,judged_fingerprint,judged_event_count)
         VALUES(?1,'user','codex',?1,'hash',1,'unknown','full','Chat',?2,?3,'done',6)",
        params![format!("settled-{index}"), now - 3_600 - index, now - 1_800],
    )
    .unwrap();
}

/// The seeded chat as it stands before any sweep: its last message is `at` (ingest stamps the
/// wall clock) and no attempt is queued yet.
fn rewind_seeded_chat(conn: &Connection, at: i64) {
    conn.execute("DELETE FROM sync_queue", []).unwrap();
    conn.execute(
        "UPDATE trajectories SET last_event_at = ?1 WHERE id NOT LIKE 'settled-%'",
        [at],
    )
    .unwrap();
}

fn queued_jobs(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM sync_queue WHERE work_kind = 'curate_trajectory' AND status = 'queued'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn an_older_unprocessed_chat_is_reached_behind_more_settled_chats_than_the_window_holds() {
    let mut conn = chat::migrated_database();
    let now = Utc::now().timestamp();
    chat::seed(&mut conn, now - 86_400);
    rewind_seeded_chat(&conn, now - 86_400);
    for index in 0..WINDOW + 10 {
        settled_chat(&conn, index, now);
    }

    assert_eq!(sweep_once(&mut conn, now).unwrap(), 1);
    assert_eq!(queued_jobs(&conn), 1);
}

#[test]
fn a_judged_chat_with_enough_new_messages_after_an_hour_is_checked_again() {
    let mut conn = chat::migrated_database();
    let now = Utc::now().timestamp();
    chat::seed(&mut conn, now);
    rewind_seeded_chat(&conn, now - 1_000);
    conn.execute(
        "UPDATE trajectories SET judged_at = ?1, judged_fingerprint = 'earlier', judged_event_count = 0",
        [now - 7_200],
    )
    .unwrap();

    assert_eq!(sweep_once(&mut conn, now).unwrap(), 1);
}

#[test]
fn a_judged_chat_with_few_new_messages_is_left_alone() {
    let mut conn = chat::migrated_database();
    let now = Utc::now().timestamp();
    chat::seed(&mut conn, now);
    rewind_seeded_chat(&conn, now - 1_000);
    conn.execute(
        "UPDATE trajectories SET judged_at = ?1, judged_fingerprint = 'earlier', judged_event_count = 3",
        [now - 7_200],
    )
    .unwrap();

    assert_eq!(sweep_once(&mut conn, now).unwrap(), 0);
}
