//! A person's Memory feedback is one visible, correctable rating per memory.

use exec_memory_protocol::{FeedbackRating, MemoryScopeKind};
use exec_memoryd::db::queries_feedback::{person_feedback, submit_feedback};
use exec_memoryd::db::queries_memory::insert_memory_text;
use rusqlite::Connection;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

fn counts(conn: &Connection, memory_id: &str) -> (i64, i64, i64) {
    conn.query_row(
        "SELECT helpful_count, harmful_count, (SELECT COUNT(*) FROM memory_feedback WHERE memory_id = ?1)
         FROM memory_usage WHERE memory_id = ?1",
        [memory_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .unwrap()
}

#[test]
fn person_feedback_is_retrievable_and_correctable_without_double_counting() {
    let mut conn = migrated_database();
    let a = memory_v2::project(&conn, "project-a");
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    assert_eq!(person_feedback(&conn, &memory.id).unwrap(), None);

    submit_feedback(&mut conn, &memory.id, FeedbackRating::Helpful, None).unwrap();
    assert_eq!(
        person_feedback(&conn, &memory.id).unwrap(),
        Some(FeedbackRating::Helpful)
    );
    assert_eq!(counts(&conn, &memory.id), (1, 0, 1));

    // Repeating the same choice is idempotent.
    submit_feedback(&mut conn, &memory.id, FeedbackRating::Helpful, None).unwrap();
    assert_eq!(counts(&conn, &memory.id), (1, 0, 1));

    // Correcting the choice replaces it and reverses the earlier signal.
    submit_feedback(&mut conn, &memory.id, FeedbackRating::Outdated, None).unwrap();
    assert_eq!(
        person_feedback(&conn, &memory.id).unwrap(),
        Some(FeedbackRating::Outdated)
    );
    assert_eq!(counts(&conn, &memory.id), (0, 0, 1));
}

#[test]
fn feedback_is_person_only_and_preserves_previous_agent_history() {
    let mut conn = migrated_database();
    let project = memory_v2::project(&conn, "project-a");
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&project.project_id),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_feedback(id, memory_id, rating, created_at, author)
         VALUES('previous_agent_feedback', ?1, 'helpful', 1000, 'agent')",
        [&memory.id],
    )
    .unwrap();
    conn.execute(
        "INSERT OR IGNORE INTO memory_usage(memory_id) VALUES(?1)",
        [&memory.id],
    )
    .unwrap();
    conn.execute(
        "UPDATE memory_usage SET helpful_count = 1 WHERE memory_id = ?1",
        [&memory.id],
    )
    .unwrap();

    for _ in 0..2 {
        submit_feedback(&mut conn, &memory.id, FeedbackRating::Helpful, None).unwrap();
    }
    assert_eq!(counts(&conn, &memory.id), (2, 0, 2));
    assert_eq!(
        person_feedback(&conn, &memory.id).unwrap(),
        Some(FeedbackRating::Helpful)
    );
    submit_feedback(&mut conn, &memory.id, FeedbackRating::Outdated, None).unwrap();
    assert_eq!(counts(&conn, &memory.id), (1, 0, 2));
    let authors: (i64, i64) = conn
        .query_row(
            "SELECT SUM(author = 'person'), SUM(author = 'agent')
         FROM memory_feedback WHERE memory_id = ?1",
            [&memory.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(authors, (1, 1));
}
