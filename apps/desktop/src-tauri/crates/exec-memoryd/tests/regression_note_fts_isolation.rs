//! A disposable scoped FTS corpus must not change retrieval authority or paging.
use crate::support::note_reads::{fixture, memory_v2, retrieve};
use exec_memory_protocol::*;
use exec_memoryd::db::{queries_memory::insert_memory_text, DbHandle};
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

fn seed(db: &DbHandle, context: &CheckoutContext, title: &str, body: &str) -> MemoryRecord {
    db.with_writer(|conn| {
        insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&context.project_id),
            title,
            body,
            &[],
        )
        .unwrap()
    })
}

fn request(query: &str, limit: usize) -> RetrieveRequest {
    RetrieveRequest {
        query: Some(query.into()),
        scope: RetrievalScope::Project,
        detail: RetrievalDetail::Full,
        limit: Some(limit),
        ..Default::default()
    }
}

#[tokio::test]
async fn a_scoped_corpus_switch_preserves_scores_and_an_existing_cursor() {
    let (_root, db, a, _, _) = fixture();
    for (title, body) in [
        ("Rivet desktop", "rivet rivet desktop"),
        ("Console guidance", "rivet desktop console"),
        ("Build guidance", "rivet desktop build pipeline"),
    ] {
        seed(&db, &a, title, body);
    }
    let query = request("rivet", 20);
    let baseline = retrieve(&db, query.clone(), Some(a.clone())).await.unwrap();
    assert_eq!(baseline.items.len(), 3);
    let first = retrieve(&db, request("rivet", 1), Some(a.clone()))
        .await
        .unwrap();
    assert!(first.next_cursor.is_some());
    let b = db.with_writer(|conn| memory_v2::project(conn, "unrelated-corpus"));
    for index in 0..20 {
        seed(
            &db,
            &b,
            &format!("Rivet {index}"),
            "rivet rivet rivet unrelated",
        );
    }
    let other = retrieve(&db, query.clone(), Some(b.clone())).await.unwrap();
    assert_eq!(other.items.len(), 20);
    assert!(other
        .items
        .iter()
        .all(|item| item.path.starts_with(&b.root_path)));
    let second = retrieve(
        &db,
        RetrieveRequest {
            cursor: first.next_cursor,
            ..request("rivet", 1)
        },
        Some(a.clone()),
    )
    .await
    .unwrap();
    assert_eq!(second.items[0].id, baseline.items[1].id);
    let after = retrieve(&db, query, Some(a)).await.unwrap();
    for (before, after) in baseline.items.iter().zip(&after.items) {
        assert_eq!(before.id, after.id);
        assert!((before.score - after.score).abs() < 0.000_001);
    }
}

#[tokio::test]
async fn concurrent_retrievals_never_read_another_checkout_working_corpus() {
    let (_root, db, a, _, _) = fixture();
    let b = db.with_writer(|conn| memory_v2::project(conn, "concurrent-corpus"));
    let expected_a = seed(&db, &a, "Rivet alpha", "rivet alpha private instructions");
    let expected_b = seed(&db, &b, "Rivet bravo", "rivet bravo private instructions");
    let mut tasks = Vec::new();
    for index in 0..12 {
        let db = Arc::clone(&db);
        let (context, expected) = if index % 2 == 0 {
            (a.clone(), expected_a.id.clone())
        } else {
            (b.clone(), expected_b.id.clone())
        };
        tasks.push(tokio::spawn(async move {
            let page = retrieve(&db, request("rivet", 5), Some(context.clone()))
                .await
                .unwrap();
            assert_eq!(page.items.len(), 1);
            assert_eq!(page.items[0].id, expected);
            assert!(page.items[0].path.starts_with(&context.root_path));
        }));
    }
    for task in tasks {
        task.await.unwrap();
    }
    let count: i64 = db.with_writer(|conn| {
        conn.query_row("SELECT COUNT(*) FROM memory_note_search", [], |row| {
            row.get(0)
        })
        .unwrap()
    });
    // Each checkout has the seeded note; A also has the fixture's setup note.
    assert!(count <= 2, "unrelated corpora must not accumulate: {count}");
}

#[tokio::test]
async fn fts_syntax_is_literal_and_code_tokens_and_stemming_remain_searchable() {
    let (_root, db, context, _, _) = fixture();
    let note = seed(
        &db,
        &context,
        "Installing desktop tooling",
        "Inspect ConsoleAppLayout and apps/desktop/ui/front_end.rs before installing tooling",
    );
    for query in [
        "ConsoleAppLayout",
        "front_end",
        "apps/desktop/ui",
        "install",
    ] {
        let page = retrieve(&db, request(query, 5), Some(context.clone()))
            .await
            .unwrap();
        assert!(
            page.items.iter().any(|item| item.id == note.id),
            "query: {query}"
        );
    }
    for query in [
        "\"install\"",
        "install*",
        "title:install",
        "(install OR tooling)",
        "NEAR(install tooling)",
        "\"",
        "*",
        "()",
        "NOT OR AND",
    ] {
        let page = retrieve(&db, request(query, 5), Some(context.clone())).await;
        assert!(
            page.is_ok(),
            "query {query:?} was interpreted as FTS syntax: {page:?}"
        );
    }
    let quote = retrieve(&db, request("\"", 5), Some(context))
        .await
        .unwrap();
    assert!(
        quote.items.is_empty(),
        "punctuation alone must not return unrelated memories"
    );
}

#[tokio::test]
async fn a_failed_scope_refresh_rolls_back_deletions_and_can_be_retried() {
    let (_root, db, a, _, _) = fixture();
    let original = seed(&db, &a, "Rollbackold instructions", "rollbackold guidance");
    let first = retrieve(&db, request("rollbackold", 5), Some(a.clone()))
        .await
        .unwrap();
    assert_eq!(first.items[0].id, original.id);
    let b = db.with_writer(|conn| memory_v2::project(conn, "rollback-corpus"));
    let replacement = seed(&db, &b, "Rollbacknew instructions", "rollbacknew guidance");
    let before: Vec<i64> = db.with_writer(|conn| {
        conn.prepare("SELECT rowid FROM memory_note_search ORDER BY rowid")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    });
    let deleted = Arc::new(AtomicBool::new(false));
    let denied = Arc::new(AtomicBool::new(false));
    db.with_writer(|conn| {
        let deleted = Arc::clone(&deleted);
        let denied = Arc::clone(&denied);
        conn.authorizer(Some(move |context: AuthContext<'_>| match context.action {
            AuthAction::Delete {
                table_name: "memory_note_search",
            } => {
                deleted.store(true, Ordering::SeqCst);
                Authorization::Allow
            }
            AuthAction::Insert {
                table_name: "memory_note_search",
            } => {
                denied.store(true, Ordering::SeqCst);
                Authorization::Deny
            }
            _ => Authorization::Allow,
        }))
        .unwrap();
    });
    let failed = retrieve(&db, request("rollbacknew", 5), Some(b.clone())).await;
    db.with_writer(|conn| {
        conn.authorizer(None::<fn(AuthContext<'_>) -> Authorization>)
            .unwrap();
    });
    assert!(
        failed.is_err(),
        "injected index insertion failure must reach caller"
    );
    assert!(
        deleted.load(Ordering::SeqCst),
        "stale rows must be deleted before the injected failure"
    );
    assert!(
        denied.load(Ordering::SeqCst),
        "the injected insertion failure was not reached"
    );
    db.with_writer(|conn| {
        let after: Vec<i64> = conn
            .prepare("SELECT rowid FROM memory_note_search ORDER BY rowid")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(
            before, after,
            "failed refresh deleted the prior working corpus"
        );
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM memory_note_search WHERE memory_note_search MATCH 'rollbackold'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(count, 1);
    });
    let retried = retrieve(&db, request("rollbacknew", 5), Some(b))
        .await
        .unwrap();
    assert_eq!(retried.items[0].id, replacement.id);
}
