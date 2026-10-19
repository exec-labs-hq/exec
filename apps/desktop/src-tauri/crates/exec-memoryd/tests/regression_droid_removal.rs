//! Droid was removed as a built-in agent. Migration 0005 clears what an earlier version
//! imported for it, so Memory is not left with a source it can no longer sync or manage.
//! Foreign keys are enforced, so the test seeds the rows that could block the delete.

use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use rusqlite::{params, Connection};

#[path = "support/memory_v2.rs"]
mod memory_v2;

const MIGRATION: &str = include_str!("../migrations/0005_remove_droid.sql");

/// One source, one chat with an event and evidence, and a queued chat job for `harness`.
fn seed_agent(conn: &mut Connection, harness: &str) -> String {
    upsert_source(
        conn,
        harness,
        "local_filesystem",
        &format!("harness_{harness}"),
        true,
        "tools_and_output",
    )
    .unwrap();
    let chat = insert_or_get_trajectory(
        conn,
        "user",
        harness,
        &format!("session-{harness}"),
        None,
        "default",
        1,
        "complete",
        "A chat",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO trajectory_events (id, trajectory_id, logical_key, revision_hash, sequence, occurred_at, event_kind, content_hash)
         VALUES (?1, ?2, 'k', 'r', 1, 1, 'user', 'h')",
        params![format!("event-{harness}"), chat.id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO trajectory_fts (trajectory_id, event_id, title, content_text)
         VALUES (?1, ?2, 'A chat', 'indexed text')",
        params![chat.id, format!("event-{harness}")],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_evidence (id, trajectory_id, summary) VALUES (?1, ?2, 'seen')",
        params![format!("evidence-{harness}"), chat.id],
    )
    .unwrap();
    enqueue_curation(conn, &chat.id, 4).unwrap();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at, relation, source_trajectory_id)
         VALUES (?1, 'user_global', 'Lesson', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new', ?2)",
        params![format!("candidate-{harness}"), chat.id],
    )
    .unwrap();
    chat.id
}

fn count(conn: &Connection, sql: &str, harness: &str) -> i64 {
    conn.query_row(sql, [harness], |row| row.get(0)).unwrap()
}

#[test]
fn removing_droid_clears_its_data_and_leaves_every_other_agent_alone() {
    let mut conn = memory_v2::migrated_database();
    let droid_chat = seed_agent(&mut conn, "droid");
    let codex_chat = seed_agent(&mut conn, "codex");

    conn.execute_batch(MIGRATION)
        .expect("the delete must not be blocked by a foreign key");

    for (table, sql) in [
        (
            "sources",
            "SELECT COUNT(*) FROM sources WHERE harness_id = ?1",
        ),
        (
            "chats",
            "SELECT COUNT(*) FROM trajectories WHERE harness_id = ?1",
        ),
        (
            "events",
            "SELECT COUNT(*) FROM trajectory_events WHERE id = 'event-' || ?1",
        ),
        (
            "search index",
            "SELECT COUNT(*) FROM trajectory_fts WHERE event_id = 'event-' || ?1",
        ),
        (
            "evidence",
            "SELECT COUNT(*) FROM memory_evidence WHERE id = 'evidence-' || ?1",
        ),
    ] {
        assert_eq!(count(&conn, sql, "droid"), 0, "droid {table} must be gone");
        assert_eq!(count(&conn, sql, "codex"), 1, "codex {table} must stay");
    }
    let jobs = |chat: &str| -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE subject_id = ?1",
            [chat],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(jobs(&droid_chat), 0, "a removed chat keeps no queued job");
    assert_eq!(jobs(&codex_chat), 1);

    let link = |candidate: &str| -> Option<String> {
        conn.query_row(
            "SELECT source_trajectory_id FROM memory_candidates WHERE id = ?1",
            [candidate],
            |row| row.get(0),
        )
        .unwrap()
    };
    assert_eq!(
        link("candidate-droid"),
        None,
        "a lesson keeps its text and loses only the link to the removed chat"
    );
    assert_eq!(link("candidate-codex"), Some(codex_chat));
}

#[test]
fn removing_droid_on_a_database_that_never_had_it_changes_nothing() {
    let conn = memory_v2::migrated_database();
    conn.execute_batch(MIGRATION).unwrap();
    conn.execute_batch(MIGRATION).unwrap();
}

#[test]
fn stored_droid_writer_setting_resets_to_the_default_route() {
    use exec_memory_protocol::MemorySettings;
    use exec_memoryd::db::queries_settings::get_settings;

    let conn = memory_v2::migrated_database();
    conn.execute(
        r#"INSERT INTO memory_settings (id, settings_json, updated_at)
           VALUES (1, '{"version":1,"agent_session_write_cap":12,"lessons_per_day":15,"writer_route":{"candidates":[{"interface_mode":"terminal","harness_id":"terminal:curated:droid"}]}}', 1)"#,
        [],
    )
    .unwrap();
    let settings = get_settings(&conn).unwrap();
    assert_eq!(settings.agent_session_write_cap, 12);
    assert_eq!(settings.lessons_per_day, 15);
    assert_eq!(
        settings.writer_route,
        MemorySettings::default().writer_route
    );
}

#[test]
fn deleting_a_sources_imported_data_clears_fts_and_preserves_candidate_lessons() {
    use exec_memoryd::db::queries_source::delete_source_data;

    let mut conn = memory_v2::migrated_database();
    let codex_chat = seed_agent(&mut conn, "codex");
    let source_id: String = conn
        .query_row(
            "SELECT id FROM sources WHERE harness_id = 'codex'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    delete_source_data(&mut conn, &source_id)
        .expect("purging source data must succeed even when a candidate references a chat");

    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM trajectories WHERE harness_id = ?1",
            "codex"
        ),
        0
    );
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM trajectory_fts WHERE event_id = 'event-' || ?1",
            "codex"
        ),
        0
    );
    let jobs: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE subject_id = ?1",
            [&codex_chat],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(jobs, 0);
    let link: Option<String> = conn
        .query_row(
            "SELECT source_trajectory_id FROM memory_candidates WHERE id = 'candidate-codex'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(link, None);
}
