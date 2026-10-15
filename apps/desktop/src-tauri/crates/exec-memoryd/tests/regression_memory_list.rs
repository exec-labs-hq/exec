//! T3: Memory list filtering is status-aware, project-scoped, and paginated.

use exec_memory_protocol::{Actor, MemoryScopeKind, MemoryStatus, Via};
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::queries_memory_list::list_memories;
use exec_memoryd::db::queries_memory_state::archive_memory;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

#[test]
fn list_memories_filters_by_status_query_and_project_before_paginating() {
    let mut conn = migrated_database();
    let a = memory_v2::project(&conn, "project-a");
    let b = memory_v2::project(&conn, "project-b");
    let active = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        "Use pnpm",
        "Use pnpm for installs.",
        &["pnpm"],
    )
    .unwrap();
    let second_active = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        "Use yarn",
        "Use yarn only for the legacy workspace.",
        &["yarn"],
    )
    .unwrap();
    let archived = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        "Old deploy step",
        "Use the retired deploy command.",
        &["deploy"],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&b.project_id),
        "Other project",
        "This must never appear in proj_a.",
        &["other"],
    )
    .unwrap();
    archive_memory(&mut conn, &archived.id, &Actor::user(), Via::Ui).unwrap();

    let active_page = list_memories(
        &conn,
        Some(MemoryStatus::Active),
        Some("pnpm"),
        Some(&a.project_id),
        20,
        None,
    )
    .unwrap();
    assert_eq!(active_page.memories, vec![active.clone()]);
    assert_eq!(active_page.counts.active, 2);
    assert_eq!(active_page.counts.archived, 1);
    assert_eq!(active_page.counts.all, 3);

    let archived_page = list_memories(
        &conn,
        Some(MemoryStatus::Archived),
        None,
        Some(&a.project_id),
        20,
        None,
    )
    .unwrap();
    assert_eq!(archived_page.memories.len(), 1);
    assert_eq!(archived_page.memories[0].id, archived.id);

    let all_page =
        list_memories(&conn, None, Some("deploy"), Some(&a.project_id), 1, None).unwrap();
    assert_eq!(all_page.memories.len(), 1);
    assert_eq!(all_page.memories[0].id, archived.id);
    assert!(all_page.next_cursor.is_none());

    let first_active_page = list_memories(
        &conn,
        Some(MemoryStatus::Active),
        None,
        Some(&a.project_id),
        1,
        None,
    )
    .unwrap();
    let next_cursor = first_active_page
        .next_cursor
        .as_deref()
        .expect("a second active row needs a cursor");
    let second_active_page = list_memories(
        &conn,
        Some(MemoryStatus::Active),
        None,
        Some(&a.project_id),
        1,
        Some(next_cursor),
    )
    .unwrap();
    assert!(second_active_page.next_cursor.is_none());
    assert_ne!(
        first_active_page.memories[0].id,
        second_active_page.memories[0].id
    );
    assert!(
        [active.id, second_active.id].contains(&first_active_page.memories[0].id),
        "only active project rows may be paginated"
    );
}

#[test]
fn list_memories_treats_search_wildcards_as_literal_text() {
    let mut conn = migrated_database();
    let a = memory_v2::project(&conn, "project-a");
    let literal = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        r"Use 100% of build_cache\logs",
        "Literal search metacharacters belong to this title.",
        &[],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&a.project_id),
        "Use 100x of buildXcache logs",
        "This title must not match wildcards from another title.",
        &[],
    )
    .unwrap();

    for query in ["%", "_", r"\"] {
        let page = list_memories(&conn, None, Some(query), Some(&a.project_id), 20, None).unwrap();
        assert_eq!(
            page.memories.len(),
            1,
            "query {query:?} should match literally"
        );
        assert_eq!(page.memories[0].id, literal.id);
    }
}

#[tokio::test]
async fn create_memory_dispatch_op_creates_note_and_lists_it() {
    use exec_memory_protocol::{MemoryOp, MemoryResult, RawDraft};
    use exec_memoryd::{db::DbHandle, health::HealthTracker, server::dispatch::dispatch_op};
    use std::sync::Arc;

    let temporary = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(temporary.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let fixture = temporary.path().to_path_buf();
    let project = db
        .with_write(move |conn| {
            memory_v2::configure(conn, &fixture);
            Ok(memory_v2::project(conn, "project-create"))
        })
        .await
        .unwrap();
    let health = Arc::new(HealthTracker::new());

    let MemoryResult::CreateMemory(created) = dispatch_op(
        &db,
        &health,
        MemoryOp::CreateMemory {
            operation_id: "op-create-dispatch-1".into(),
            draft: RawDraft {
                title: "Always run cargo check".into(),
                lines: vec!["Run cargo check before opening a PR.".into()],
                labels: vec!["rust".into()],
                applies_when: Some("When modifying Rust code".into()),
                refs: vec!["Cargo.toml".into()],
                scope_kind: MemoryScopeKind::Project,
                scope_id: Some(project.project_id.clone()),
            },
        },
    )
    .await
    .unwrap() else {
        panic!("expected CreateMemory result");
    };

    let MemoryResult::ListMemories(page) = dispatch_op(
        &db,
        &health,
        MemoryOp::ListMemories {
            status: Some(MemoryStatus::Active),
            query: None,
            project_id: Some(project.project_id),
            limit: Some(20),
            cursor: None,
        },
    )
    .await
    .unwrap() else {
        panic!("expected ListMemories result");
    };
    assert_eq!(page.memories, vec![created]);
}
