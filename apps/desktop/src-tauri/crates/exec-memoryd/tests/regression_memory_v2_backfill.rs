//! T2: backfill reruns remain stable and memory status parsing is explicit.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::MemoryStatus;
use exec_memoryd::db::migrate::run_migrations;
use exec_memoryd::db::queries_memory_state::parse_status;
use rusqlite::Connection;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::{database_at_0010, seed_legacy, LegacyMemory};

#[test]
fn running_the_backfill_again_changes_nothing() {
    let mut conn = database_at_0010();
    seed_legacy(
        &conn,
        LegacyMemory {
            id: "mem_a",
            kind: "workflow",
            scope_kind: "project",
            scope_id: Some("proj_a"),
            title: "One",
            body: "Body one.",
            created_at: 100,
        },
    );
    seed_legacy(
        &conn,
        LegacyMemory {
            id: "mem_b",
            kind: "workflow",
            scope_kind: "project",
            scope_id: Some("proj_a"),
            title: "Two",
            body: "Body two.",
            created_at: 200,
        },
    );
    run_migrations(&mut conn).unwrap();

    let snapshot = |connection: &Connection| -> Vec<(String, Option<String>, String)> {
        let mut statement = connection
            .prepare("SELECT id, fingerprint, status FROM memories ORDER BY id")
            .unwrap();
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .map(|row| row.unwrap())
            .collect()
    };
    let first = snapshot(&conn);
    run_migrations(&mut conn).unwrap();

    assert_eq!(first, snapshot(&conn));
    assert!(first
        .iter()
        .all(|(_, fingerprint, _)| fingerprint.is_some()));
}

#[test]
fn an_unknown_status_is_an_error_not_superseded() {
    assert!(matches!(
        parse_status("weird"),
        Err(MemoryProtocolError::Internal(_))
    ));
    assert_eq!(parse_status("active").unwrap(), MemoryStatus::Active);
    assert_eq!(parse_status("archived").unwrap(), MemoryStatus::Archived);
    assert_eq!(
        parse_status("superseded").unwrap(),
        MemoryStatus::Superseded
    );
}
