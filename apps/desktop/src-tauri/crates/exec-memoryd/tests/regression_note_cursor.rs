//! Runtime feedback changes ranking even when authoritative note bytes stay unchanged.
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memory_protocol::*;
use exec_memoryd::{
    db::{queries_memory::insert_memory_text, DbHandle},
    health::HealthTracker,
    server::dispatch::dispatch_op,
};
use std::sync::Arc;

#[tokio::test]
async fn feedback_between_pages_invalidates_the_existing_ranked_cursor() {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_writer(|conn| {
        memory_v2::configure(conn, root.path());
        for index in 0..6 {
            insert_memory_text(
                conn,
                MemoryScopeKind::UserGlobal,
                None,
                &format!("Guidance {index}"),
                "Use pnpm for repository checks",
                &[],
            )
            .unwrap();
        }
    });
    let health = Arc::new(HealthTracker::new());
    let request = RetrieveRequest {
        query: Some("pnpm".into()),
        scope: RetrievalScope::Personal,
        limit: Some(2),
        ..Default::default()
    };
    let MemoryResult::Retrieve(first) = dispatch_op(
        &db,
        &health,
        MemoryOp::Retrieve {
            request: request.clone(),
            checkout: None,
        },
    )
    .await
    .unwrap() else {
        panic!("wrong result");
    };
    let affected = &first.items[0].id;
    db.with_writer(|conn| {
        exec_memoryd::db::queries_feedback::submit_feedback(
            conn,
            affected,
            FeedbackRating::Harmful,
            None,
        )
        .unwrap();
    });
    let result = dispatch_op(
        &db,
        &health,
        MemoryOp::Retrieve {
            request: RetrieveRequest {
                cursor: first.next_cursor,
                ..request
            },
            checkout: None,
        },
    )
    .await;
    assert!(
        matches!(result, Err(MemoryProtocolError::Conflict(_))),
        "{result:?}"
    );
}
