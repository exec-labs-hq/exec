//! Regression coverage for the precision-first, project-aware search contract.

use exec_memory_protocol::MemoryScopeKind;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::run_migrations;
use exec_memoryd::projects::{list_projects, resolve_known_project, upsert_project};
use exec_memoryd::search::searcher::{execute_search_v2, SearchOptions};
use rusqlite::Connection;

fn database() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn
}

#[test]
fn migration_rebuilds_memory_fts_with_porter_tokenizer() {
    let conn = database();
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert!(sql.contains("porter unicode61"));
}

#[test]
fn distinct_terms_are_required_before_broad_relaxation() {
    let mut conn = database();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_search"),
        "Run pnpm inside Docker",
        "Use pnpm in the Docker build stage.",
        &["build"],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_search"),
        "Run pnpm locally",
        "Install dependencies with pnpm.",
        &["build"],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_search"),
        "Container logging",
        "Docker logs help diagnose startup errors.",
        &["runtime"],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "pnpm docker",
            project_id: Some("proj_search"),
            include_global: false,
            ..SearchOptions::default()
        },
    )
    .unwrap();

    assert_eq!(page.total_matches, 1);
    assert_eq!(page.results.len(), 1);
    assert_eq!(page.results[0].title, "Run pnpm inside Docker");
}

#[test]
fn bm25_candidate_cap_keeps_the_best_of_more_than_two_hundred_matches() {
    let mut conn = database();
    for index in 0..200 {
        insert_memory_text(
            &mut conn,
            MemoryScopeKind::Project,
            Some("proj_ranked"),
            &format!("Generic note {index}"),
            "rivet",
            &[],
        )
        .unwrap();
    }
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_ranked"),
        "Rivet critical fix",
        "Use rivet to repair the release pipeline.",
        &[],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "rivet",
            project_id: Some("proj_ranked"),
            include_global: false,
            ..SearchOptions::default()
        },
    )
    .unwrap();
    assert!(
        page.results
            .iter()
            .any(|result| result.title == "Rivet critical fix"),
        "a high-relevance hit must be ranked before the candidate cap"
    );
}

#[test]
fn unknown_project_never_widens_the_search_scope() {
    let mut conn = database();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_known"),
        "Use the migration runner",
        "Run the migration command before deployment.",
        &["database"],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "migration",
            project_id: Some("unknown-project"),
            include_global: false,
            ..SearchOptions::default()
        },
    )
    .unwrap();

    assert!(page.results.is_empty());
}

#[test]
fn common_term_is_limited_and_prompts_for_a_distinctive_word() {
    let mut conn = database();
    for index in 0..12 {
        insert_memory_text(
            &mut conn,
            MemoryScopeKind::Project,
            Some("proj_common"),
            &format!("Install package {index}"),
            "Install the package before running the verification command.",
            &["setup"],
        )
        .unwrap();
    }

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "install",
            project_id: Some("proj_common"),
            include_global: false,
            limit: Some(5),
            ..SearchOptions::default()
        },
    )
    .unwrap();

    assert_eq!(page.total_matches, 12);
    assert_eq!(page.results.len(), 5);
    assert!(page.refine_hint.is_some());
}

#[test]
fn porter_stemming_and_known_project_registry_are_available() {
    let mut conn = database();
    upsert_project(&conn, "proj_api", "api-gateway").unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_api"),
        "Installing the migration tool",
        "Run the tool before deployment.",
        &["database"],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "install",
            project_id: Some("proj_api"),
            include_global: false,
            ..SearchOptions::default()
        },
    )
    .unwrap();

    assert_eq!(page.results.len(), 1);
    assert_eq!(
        resolve_known_project(&conn, "API-GATEWAY")
            .unwrap()
            .as_deref(),
        Some("proj_api")
    );
    assert!(resolve_known_project(&conn, "does-not-exist")
        .unwrap()
        .is_none());
    assert_eq!(list_projects(&conn).unwrap()[0].display_name, "api-gateway");
}
