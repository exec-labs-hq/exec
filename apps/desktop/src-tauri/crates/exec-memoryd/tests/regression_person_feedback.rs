//! A person's Memory feedback is one visible, correctable rating per memory.

use exec_memory_protocol::{FeedbackRating, MemoryMutationAuthority, MemoryScopeKind};
use exec_memoryd::db::queries_feedback::{person_feedback, submit_feedback};
use exec_memoryd::db::queries_memory::insert_memory_text;
use rusqlite::Connection;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

fn counts(conn: &Connection, memory_id: &str) -> (i64, i64, i64) {
    conn.query_row(
        "SELECT helpful_count, harmful_count, (SELECT COUNT(*) FROM memory_feedback WHERE memory_id = ?1)
         FROM memories WHERE id = ?1",
        [memory_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .unwrap()
}

#[test]
fn person_feedback_is_retrievable_and_correctable_without_double_counting() {
    let mut conn = migrated_database();
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    let person = MemoryMutationAuthority::Person;
    assert_eq!(person_feedback(&conn, &memory.id).unwrap(), None);

    submit_feedback(
        &mut conn,
        &memory.id,
        FeedbackRating::Helpful,
        None,
        &person,
    )
    .unwrap();
    assert_eq!(
        person_feedback(&conn, &memory.id).unwrap(),
        Some(FeedbackRating::Helpful)
    );
    assert_eq!(counts(&conn, &memory.id), (1, 0, 1));

    // Repeating the same choice is idempotent.
    submit_feedback(
        &mut conn,
        &memory.id,
        FeedbackRating::Helpful,
        None,
        &person,
    )
    .unwrap();
    assert_eq!(counts(&conn, &memory.id), (1, 0, 1));

    // Correcting the choice replaces it and reverses the earlier signal.
    submit_feedback(
        &mut conn,
        &memory.id,
        FeedbackRating::Outdated,
        None,
        &person,
    )
    .unwrap();
    assert_eq!(
        person_feedback(&conn, &memory.id).unwrap(),
        Some(FeedbackRating::Outdated)
    );
    assert_eq!(counts(&conn, &memory.id), (0, 0, 1));
}

#[test]
fn agent_feedback_stays_append_only_and_separate_from_the_person_rating() {
    let mut conn = migrated_database();
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    let agent = MemoryMutationAuthority::BoundProject {
        project_id: memory.scope_id.clone().unwrap(),
    };
    submit_feedback(&mut conn, &memory.id, FeedbackRating::Helpful, None, &agent).unwrap();
    submit_feedback(&mut conn, &memory.id, FeedbackRating::Helpful, None, &agent).unwrap();
    assert_eq!(counts(&conn, &memory.id), (2, 0, 2));
    assert_eq!(person_feedback(&conn, &memory.id).unwrap(), None);

    submit_feedback(
        &mut conn,
        &memory.id,
        FeedbackRating::Helpful,
        None,
        &MemoryMutationAuthority::Person,
    )
    .unwrap();
    assert_eq!(counts(&conn, &memory.id), (3, 0, 3));
}
