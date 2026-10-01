//! End-to-end regression coverage for the optional agent search rerank.

use std::collections::BTreeMap;
use std::sync::Arc;

use exec_memory_protocol::{
    Answer, JudgeAnswers, JudgeError, MemoryOp, MemoryResult, MemoryScopeKind, SearchStep,
};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::queries_judgment::local_day;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::health::HealthTracker;
use exec_memoryd::judge::gates::Gates;
use exec_memoryd::server::dispatch::dispatch_op_with_gates;
use tempfile::TempDir;

fn seeded_db(memories: usize) -> (TempDir, Arc<DbHandle>) {
    let temporary = tempfile::tempdir().unwrap();
    let config = MemoryConfig::new(temporary.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_writer(|conn| {
        run_migrations(conn).unwrap();
        for index in 0..memories {
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some("proj_rerank"),
                &format!("Install tool {index}"),
                "Install it before running the task.",
                &["setup"],
            )
            .unwrap();
        }
    });
    (temporary, db)
}

fn search(judge_model: Option<&str>, query: &str) -> MemoryOp {
    search_with_task(judge_model, query, "Finish the installation task")
}

fn search_with_task(judge_model: Option<&str>, query: &str, task: &str) -> MemoryOp {
    MemoryOp::Search {
        query: query.into(),
        task: Some(task.into()),
        project_id: Some("proj_rerank".into()),
        labels: vec![],
        status: None,
        include_global: false,
        limit: Some(5),
        judge_model: judge_model.map(str::to_string),
    }
}

fn positive_m1() -> JudgeAnswers {
    let mut answers = BTreeMap::new();
    for index in 1..=16 {
        answers.insert(
            format!("m{index}"),
            Answer {
                noul: Some(if index == 1 { 0.9 } else { 0.1 }),
                ..Answer::default()
            },
        );
    }
    JudgeAnswers {
        model: "provider:decide-v1".into(),
        answers,
        cost_usd: None,
    }
}

#[tokio::test]
async fn agent_search_reranks_and_console_search_stays_bm25() {
    let (_temporary, db) = seeded_db(12);
    let health = Arc::new(HealthTracker::new());
    let gates = Arc::new(Gates::default());

    let ui = dispatch_op_with_gates(&db, &health, search(None, "install"), gates.clone())
        .await
        .unwrap();
    assert!(matches!(ui, MemoryResult::Search(page) if !page.reranked));

    let step = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "install"),
        gates.clone(),
    )
    .await
    .unwrap();
    let MemoryResult::SearchStep(SearchStep::NeedsRerank { state, request }) = step else {
        panic!("broad agent query must request one rerank");
    };
    let rubric_task = request.state["task"]
        .as_str()
        .expect("search relevance request has a text task");
    assert!(rubric_task.contains("Search query: install"));
    assert!(rubric_task.contains("Task: Finish the installation task"));
    let final_step = dispatch_op_with_gates(
        &db,
        &health,
        MemoryOp::SearchFinish {
            state,
            result: Ok(positive_m1()),
        },
        gates,
    )
    .await
    .unwrap();
    let MemoryResult::SearchStep(SearchStep::Done { page }) = final_step else {
        panic!("rerank must complete in one continuation");
    };
    assert!(page.reranked);
    assert_eq!(page.results.len(), 1);
    assert_eq!(page.total_matches, 1);
    assert!(page.refine_hint.is_none());
}

#[tokio::test]
async fn small_store_zero_fts_reranks_but_errors_return_the_bm25_page() {
    let (_temporary, db) = seeded_db(2);
    let health = Arc::new(HealthTracker::new());
    let gates = Arc::new(Gates::default());
    let result = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "paraphrase"),
        gates.clone(),
    )
    .await
    .unwrap();
    let MemoryResult::SearchStep(SearchStep::NeedsRerank { state, .. }) = result else {
        panic!("small zero-FTS scope must send every memory to the reranker");
    };
    let fallback = dispatch_op_with_gates(
        &db,
        &health,
        MemoryOp::SearchFinish {
            state,
            result: Err(JudgeError::Timeout),
        },
        gates.clone(),
    )
    .await
    .unwrap();
    assert!(
        matches!(fallback, MemoryResult::SearchStep(SearchStep::Done { page }) if !page.reranked && page.results.is_empty())
    );

    let success = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "paraphrase"),
        gates.clone(),
    )
    .await
    .unwrap();
    let MemoryResult::SearchStep(SearchStep::NeedsRerank { state, .. }) = success else {
        panic!("a failed attempt must not prevent a later semantic fallback rerank");
    };
    let reranked = dispatch_op_with_gates(
        &db,
        &health,
        MemoryOp::SearchFinish {
            state,
            result: Ok(positive_m1()),
        },
        gates,
    )
    .await
    .unwrap();
    assert!(
        matches!(reranked, MemoryResult::SearchStep(SearchStep::Done { page }) if page.reranked && page.total_matches == 1 && page.results.len() == 1)
    );
}

#[tokio::test]
async fn cached_answers_are_free_and_changed_revisions_miss_the_cache() {
    let (_temporary, db) = seeded_db(12);
    let health = Arc::new(HealthTracker::new());
    let gates = Arc::new(Gates::default());
    let first = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "install"),
        gates.clone(),
    )
    .await
    .unwrap();
    let MemoryResult::SearchStep(SearchStep::NeedsRerank { state, .. }) = first else {
        panic!("initial search needs a rerank");
    };
    dispatch_op_with_gates(
        &db,
        &health,
        MemoryOp::SearchFinish {
            state,
            result: Ok(positive_m1()),
        },
        gates.clone(),
    )
    .await
    .unwrap();
    let cached = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "install"),
        gates.clone(),
    )
    .await
    .unwrap();
    assert!(matches!(cached, MemoryResult::SearchStep(SearchStep::Done { page }) if page.reranked));

    let changed_task = dispatch_op_with_gates(
        &db,
        &health,
        search_with_task(
            Some("provider:decide-v1"),
            "install",
            "Verify the deployment after installation",
        ),
        gates.clone(),
    )
    .await
    .unwrap();
    assert!(matches!(
        changed_task,
        MemoryResult::SearchStep(SearchStep::NeedsRerank { .. })
    ));

    let different_model = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v2"), "install"),
        gates.clone(),
    )
    .await
    .unwrap();
    assert!(matches!(
        different_model,
        MemoryResult::SearchStep(SearchStep::NeedsRerank { .. })
    ));

    db.with_writer(|conn| {
        conn.execute(
            "UPDATE memories SET revision = revision + 1
             WHERE id = (SELECT id FROM memories ORDER BY id LIMIT 1)",
            [],
        )
        .unwrap();
    });
    let changed = dispatch_op_with_gates(
        &db,
        &health,
        search(Some("provider:decide-v1"), "install"),
        gates,
    )
    .await
    .unwrap();
    assert!(matches!(
        changed,
        MemoryResult::SearchStep(SearchStep::NeedsRerank { .. })
    ));
}

#[tokio::test]
async fn search_subcap_keeps_the_stage_one_page() {
    let (_temporary, db) = seeded_db(12);
    db.with_writer(|conn| {
        conn.execute(
            "INSERT INTO judge_usage(day, calls, search_calls, cost_usd) VALUES (?1, 150, 150, '0')",
            [local_day()],
        )
        .unwrap();
    });
    let result = dispatch_op_with_gates(
        &db,
        &Arc::new(HealthTracker::new()),
        search(Some("provider:decide-v1"), "install"),
        Arc::new(Gates::default()),
    )
    .await
    .unwrap();
    assert!(
        matches!(result, MemoryResult::SearchStep(SearchStep::Done { page }) if !page.reranked)
    );
}
