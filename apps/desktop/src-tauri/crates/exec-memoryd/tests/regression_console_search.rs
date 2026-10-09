//! Console search remains a bounded, free read of authorized note files.
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memory_protocol::{CheckoutContext, JudgeError, MemoryOp, MemoryResult, MemoryScopeKind};
use exec_memoryd::{
    db::{queries_memory::insert_memory_text, DbHandle},
    health::HealthTracker,
    judge::gates::Gates,
    server::dispatch::dispatch_op_with_gates,
};
use std::sync::Arc;

fn seeded_db(
    count: usize,
) -> (
    tempfile::TempDir,
    Arc<DbHandle>,
    CheckoutContext,
    CheckoutContext,
) {
    let root = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(root.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let (project, other) = db.with_writer(|conn| {
        memory_v2::configure(conn, root.path());
        let project = memory_v2::project(conn, "console-search");
        let other = memory_v2::project(conn, "other");
        for index in 0..count {
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some(&project.project_id),
                &format!("Install tool {index}"),
                "Install before running this task.",
                &["setup"],
            )
            .unwrap();
        }
        (project, other)
    });
    (root, db, project, other)
}

fn search(project: &CheckoutContext, query: &str) -> MemoryOp {
    MemoryOp::Search {
        query: query.into(),
        task: Some("Finish the installation task".into()),
        project_id: Some(project.project_id.clone()),
        checkout: Some(project.clone()),
        labels: vec![],
        status: None,
        include_global: false,
        limit: Some(5),
    }
}

fn assert_no_classifier_calls(db: &DbHandle) {
    let calls: i64 = db.with_writer(|conn| {
        conn.query_row(
            "SELECT COALESCE(SUM(calls),0) FROM judge_usage",
            [],
            |row| row.get(0),
        )
        .unwrap()
    });
    assert_eq!(calls, 0);
}

#[tokio::test]
async fn console_search_stays_lexical_bounded_and_free_when_classifier_is_unavailable() {
    let (_root, db, project, _) = seeded_db(12);
    let health = Arc::new(HealthTracker::new());
    let gates = Arc::new(Gates::default());
    for _ in 0..3 {
        gates.record_failure(&JudgeError::Unavailable);
    }
    assert!(!gates.classifier_open());
    let mut previous = None;
    for _ in 0..2 {
        let result =
            dispatch_op_with_gates(&db, &health, search(&project, "install"), gates.clone())
                .await
                .unwrap();
        let MemoryResult::Search(page) = result else {
            panic!("expected direct Console search page")
        };
        assert!(!page.reranked);
        assert_eq!(page.results.len(), 5);
        assert_eq!(page.total_matches, 12);
        assert!(page.truncated);
        assert!(page
            .results
            .iter()
            .all(|item| item.scope_id.as_deref() == Some(&project.project_id)));
        let ids = page
            .results
            .iter()
            .map(|item| item.memory_id.clone())
            .collect::<Vec<_>>();
        if let Some(previous) = &previous {
            assert_eq!(&ids, previous);
        }
        previous = Some(ids);
    }
    assert_no_classifier_calls(&db);
}

#[tokio::test]
async fn unknown_words_do_not_return_unrelated_scope_notes_or_start_inference() {
    let (_root, db, project, _) = seeded_db(2);
    let result = dispatch_op_with_gates(
        &db,
        &Arc::new(HealthTracker::new()),
        search(&project, "paraphrase"),
        Arc::new(Gates::default()),
    )
    .await
    .unwrap();
    let MemoryResult::Search(page) = result else {
        panic!("expected direct Console search page")
    };
    assert!(page.results.is_empty());
    assert_eq!(page.total_matches, 0);
    assert!(!page.reranked);
    assert_no_classifier_calls(&db);
}

#[tokio::test]
async fn console_search_refuses_a_mismatched_trusted_checkout() {
    let (_root, db, project, other) = seeded_db(2);
    let mut operation = search(&project, "install");
    let MemoryOp::Search { checkout, .. } = &mut operation else {
        unreachable!()
    };
    *checkout = Some(other);
    let result = dispatch_op_with_gates(
        &db,
        &Arc::new(HealthTracker::new()),
        operation,
        Arc::new(Gates::default()),
    )
    .await;
    assert!(
        matches!(
            result,
            Err(exec_memory_protocol::MemoryProtocolError::Unauthorized(_))
        ),
        "{result:?}"
    );
    assert_no_classifier_calls(&db);
}
