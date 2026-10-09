//! Generated indexes and unreadable notes remain visible in overview.
#[path = "support/note_reads.rs"]
mod note_reads;
use exec_memory_protocol::*;
use exec_memoryd::{
    db::queries_memory_state::archive_memory, health::HealthTracker, server::dispatch::dispatch_op,
};
use note_reads::fixture;
use std::sync::Arc;
#[tokio::test]
async fn overview_reports_unreadable_files_and_only_indexes_active_notes() {
    let (_root, db, checkout, project, _) = fixture();
    db.with_writer(|conn| {
        archive_memory(conn, &project.id, &Actor::user(), Via::Ui).unwrap();
    });
    std::fs::write(
        std::path::Path::new(&checkout.root_path).join(".exec/memory/invalid.md"),
        "invalid",
    )
    .unwrap();
    let MemoryResult::NotesOverview(overview) = dispatch_op(
        &db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::NotesOverview {
            scope: RetrievalScope::All,
            project_id: None,
            checkout: Some(checkout),
        },
    )
    .await
    .unwrap() else {
        panic!("wrong result");
    };
    assert_eq!(overview.project_counts.archived, 1);
    assert_eq!(overview.personal_counts.active, 1);
    assert_eq!(overview.unreadable.len(), 1);
    let index = overview.project_index.unwrap().text;
    assert!(index.contains("## Archived - skip"));
    assert!(!index
        .split("## Archived - skip")
        .next()
        .unwrap()
        .contains("Project setup"));
}

#[tokio::test]
async fn overview_reads_a_generated_index_larger_than_one_note() {
    let (_root, db, checkout, project, _) = fixture();
    let template = db.with_writer(|conn| {
        let (store, _, read) =
            exec_memoryd::db::note_access::pinned(conn, project.read_ref.as_ref().unwrap())
                .unwrap();
        drop(store);
        read.note
    });
    let path = std::path::Path::new(&checkout.root_path).join(".exec/memory");
    for index in 0..500 {
        let mut note = template.clone();
        note.id = format!("mem_{}", uuid::Uuid::new_v4());
        note.title = format!("Memory {index:03} {}", "a".repeat(60));
        std::fs::write(
            path.join(note.filename()),
            exec_memoryd::notes::render(&note).unwrap(),
        )
        .unwrap();
    }
    let MemoryResult::NotesOverview(overview) = dispatch_op(
        &db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::NotesOverview {
            scope: RetrievalScope::Project,
            project_id: None,
            checkout: Some(checkout),
        },
    )
    .await
    .unwrap() else {
        panic!("wrong result");
    };
    assert_eq!(overview.project_counts.active, 501);
    assert!(overview.project_index.unwrap().text.len() > 65_536);
}
