//! T2: the memory v2 schema, backfill, archive and history, from a database seeded at 0010.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{Actor, EventAction, MemoryScopeKind, MemoryStatus, Via};
use exec_memoryd::db::migrate::run_migrations;
use exec_memoryd::db::queries_events::{count_blocked_attempts, insert_event, list_events};
use exec_memoryd::db::queries_memory::{get_memory, insert_memory_text};
use exec_memoryd::db::queries_memory_state::{archive_memory, read_memory, restore_memory};
use exec_memoryd::search::execute_search;
use rusqlite::params;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::{database_at_0010, seed_legacy, LegacyMemory};

#[test]
fn migration_keeps_data_maps_kinds_to_labels_and_backfills() {
    let mut conn = database_at_0010();
    seed_legacy(
        &conn,
        LegacyMemory {
            id: "mem_a",
            kind: "failurefix",
            scope_kind: "project",
            scope_id: Some("proj_a"),
            title: "Fix E0308",
            body: "Use try_into().",
            created_at: 100,
        },
    );
    seed_legacy(
        &conn,
        LegacyMemory {
            id: "mem_b",
            kind: "userglobal_kind_is_not_real",
            scope_kind: "userglobal",
            scope_id: None,
            title: "Global rule",
            body: "Always clippy.",
            created_at: 200,
        },
    );
    // Same words, different spacing and punctuation, created later: a duplicate.
    seed_legacy(
        &conn,
        LegacyMemory {
            id: "mem_dup",
            kind: "workflow",
            scope_kind: "project",
            scope_id: Some("proj_a"),
            title: "fix  e0308!",
            body: "use try_into",
            created_at: 300,
        },
    );

    run_migrations(&mut conn).unwrap();

    let labels: String = conn
        .query_row("SELECT labels FROM memories WHERE id = 'mem_a'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(labels, "failure-fix");
    let scope: String = conn
        .query_row(
            "SELECT scope_kind FROM memories WHERE id = 'mem_b'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(scope, "user_global", "scope spelling is normalized");

    // The kind column is gone.
    assert!(conn.prepare("SELECT kind FROM memories").is_err());
    assert!(conn.prepare("SELECT kind FROM memory_candidates").is_err());

    // Every memory has a created event by the person via scan review.
    let created: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_events WHERE action = 'created' AND actor_kind = 'user' AND via = 'scan_review'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(created, 3);

    // Fingerprints are filled, and the newer duplicate is superseded, not lost.
    let fp_a: Option<String> = conn
        .query_row(
            "SELECT fingerprint FROM memories WHERE id = 'mem_a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(fp_a.is_some());
    let (status, by): (String, Option<String>) = conn
        .query_row(
            "SELECT status, superseded_by FROM memories WHERE id = 'mem_dup'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (status.as_str(), by.as_deref()),
        ("superseded", Some("mem_a"))
    );
    let dup_in_fts: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_id = 'mem_dup'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(dup_in_fts, 0, "a superseded memory is not searchable");

    // The record reads back with its label and the person as author.
    let record = read_memory(&conn, "mem_a").unwrap();
    assert_eq!(record.labels, vec!["failure-fix".to_string()]);
    assert_eq!(record.created_by, Actor::user());
    assert_eq!(record.revision, 1);
}

#[test]
fn archive_and_restore_are_idempotent_write_events_and_toggle_search() {
    let mut conn = database_at_0010();
    run_migrations(&mut conn).unwrap();
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    assert_eq!(memory.status, MemoryStatus::Active);
    assert_eq!(
        execute_search(&conn, "pnpm", Some("proj_a"), false, 10)
            .unwrap()
            .len(),
        1
    );

    let person = Actor::user();
    let archived = archive_memory(&mut conn, &memory.id, &person, Via::Ui).unwrap();
    assert_eq!(archived.status, MemoryStatus::Archived);
    assert!(archived.archived_at.is_some());
    let again = archive_memory(&mut conn, &memory.id, &person, Via::Ui).unwrap();
    assert_eq!(
        again.archived_at, archived.archived_at,
        "archiving twice changes nothing"
    );
    assert!(
        execute_search(&conn, "pnpm", Some("proj_a"), false, 10)
            .unwrap()
            .is_empty(),
        "agents cannot find it"
    );
    // The record itself is still readable by id (the UI shows it in the Archived tab).
    assert!(get_memory(&conn, &memory.id, Some("proj_a")).is_ok());

    let restored = restore_memory(&mut conn, &memory.id, &person, Via::Ui).unwrap();
    assert_eq!(restored.status, MemoryStatus::Active);
    assert!(restored.archived_at.is_none());
    restore_memory(&mut conn, &memory.id, &person, Via::Ui).unwrap();
    assert_eq!(
        execute_search(&conn, "pnpm", Some("proj_a"), false, 10)
            .unwrap()
            .len(),
        1
    );

    let events = list_events(&conn, &memory.id, 50).unwrap();
    let actions: Vec<EventAction> = events.iter().map(|e| e.action).collect();
    assert_eq!(
        actions,
        vec![
            EventAction::Restored,
            EventAction::Archived,
            EventAction::Created
        ],
        "newest first, no duplicates from idempotent calls"
    );
}

#[test]
fn a_superseded_memory_cannot_be_archived_and_blocked_attempts_are_counted() {
    let mut conn = database_at_0010();
    run_migrations(&mut conn).unwrap();
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Use pnpm",
        "Use pnpm.",
        &[],
    )
    .unwrap();
    conn.execute(
        "UPDATE memories SET status = 'superseded' WHERE id = ?1",
        params![memory.id],
    )
    .unwrap();
    let err = archive_memory(&mut conn, &memory.id, &Actor::user(), Via::Ui).unwrap_err();
    assert!(matches!(err, MemoryProtocolError::InvalidRequest(_)));

    let live = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Other",
        "Other body.",
        &[],
    )
    .unwrap();
    let agent = Actor::agent(Some("codex".into()));
    insert_event(
        &conn,
        &live.id,
        EventAction::BlockedAttempt,
        &agent,
        Via::Mcp,
        None,
    )
    .unwrap();
    insert_event(
        &conn,
        &live.id,
        EventAction::BlockedAttempt,
        &agent,
        Via::Mcp,
        None,
    )
    .unwrap();
    assert_eq!(count_blocked_attempts(&conn, &live.id).unwrap(), 2);
}

#[test]
fn the_same_content_cannot_be_stored_twice_in_one_scope() {
    let mut conn = database_at_0010();
    run_migrations(&mut conn).unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "Use pnpm",
        "Use pnpm.",
        &[],
    )
    .unwrap();
    let err = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_a"),
        "use PNPM!",
        "use pnpm",
        &[],
    )
    .unwrap_err();
    assert!(
        matches!(err, MemoryProtocolError::InvalidRequest(_)),
        "unique index catches it: {err:?}"
    );
    // A different scope may hold the same text.
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_b"),
        "Use pnpm",
        "Use pnpm.",
        &[],
    )
    .unwrap();
}
