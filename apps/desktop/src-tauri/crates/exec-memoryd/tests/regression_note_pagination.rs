//! Retrieval pagination spans the full eligible ranked set rather than legacy search candidates.
use exec_memory_protocol::*;
use exec_memoryd::{
    db::{note_access, queries_memory::insert_memory_text, DbHandle},
    health::HealthTracker,
    server::dispatch::dispatch_op,
};
use std::{collections::BTreeSet, fs, sync::Arc};

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[tokio::test]
async fn lexical_pages_include_more_than_two_hundred_matching_notes() {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_writer(|conn| {
        memory_v2::configure(conn, root.path());
        let record = insert_memory_text(
            conn,
            MemoryScopeKind::UserGlobal,
            None,
            "Guidance",
            "Use pnpm for repository checks",
            &[],
        )
        .unwrap();
        let store = note_access::store(conn).unwrap();
        let lane = store.personal_lane().unwrap();
        let template = store.get(&lane, &record.id).unwrap().note;
        fs::remove_file(record.path.unwrap()).unwrap();
        for index in 0..250 {
            let mut note = template.clone();
            note.id = format!("mem_{index:08x}-d086-4870-abc6-725251e8a263");
            note.title = format!("Guidance {index}");
            fs::write(
                lane.path().join(note.filename()),
                exec_memoryd::notes::render(&note).unwrap(),
            )
            .unwrap();
        }
    });
    let health = Arc::new(HealthTracker::new());
    let mut seen = BTreeSet::new();
    let mut cursor = None;
    loop {
        let request = RetrieveRequest {
            query: Some("pnpm".into()),
            scope: RetrievalScope::Personal,
            limit: Some(20),
            cursor,
            ..Default::default()
        };
        let MemoryResult::Retrieve(page) = dispatch_op(
            &db,
            &health,
            MemoryOp::Retrieve {
                request,
                checkout: None,
            },
        )
        .await
        .unwrap() else {
            panic!("wrong result");
        };
        assert_eq!(page.total, 250);
        for item in page.items {
            assert!(seen.insert(item.id), "page repeated a note");
        }
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen.len(), 250);
}
