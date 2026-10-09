//! Regression coverage for the precision-first, project-aware search contract.

use exec_memory_protocol::MemoryScopeKind;
use exec_memoryd::db::queries_memory::insert_memory_text;
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memoryd::projects::{list_projects, resolve_known_project, upsert_project};
use exec_memoryd::search::searcher::{execute_search_v2, SearchOptions};

fn database() -> memory_v2::TestDatabase {
    memory_v2::migrated_database()
}

#[test]
fn distinct_terms_are_required_before_broad_relaxation() {
    let mut conn = database();
    let project_proj_search = memory_v2::project(&conn, "proj_search");

    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_search.project_id.as_str()),
        "Run pnpm inside Docker",
        "Use pnpm in the Docker build stage.",
        &["build"],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_search.project_id.as_str()),
        "Run pnpm locally",
        "Install dependencies with pnpm.",
        &["build"],
    )
    .unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_search.project_id.as_str()),
        "Container logging",
        "Docker logs help diagnose startup errors.",
        &["runtime"],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "pnpm docker",
            project_id: Some(project_proj_search.project_id.as_str()),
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
    let project_proj_ranked = memory_v2::project(&conn, "proj_ranked");

    for index in 0..200 {
        insert_memory_text(
            &mut conn,
            MemoryScopeKind::Project,
            Some(project_proj_ranked.project_id.as_str()),
            &format!("Generic note {index}"),
            "rivet",
            &[],
        )
        .unwrap();
    }
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_ranked.project_id.as_str()),
        "Rivet critical fix",
        "Use rivet to repair the release pipeline.",
        &[],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "rivet",
            project_id: Some(project_proj_ranked.project_id.as_str()),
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
    let project_proj_known = memory_v2::project(&conn, "proj_known");

    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_known.project_id.as_str()),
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
    let project_proj_common = memory_v2::project(&conn, "proj_common");

    for index in 0..12 {
        insert_memory_text(
            &mut conn,
            MemoryScopeKind::Project,
            Some(project_proj_common.project_id.as_str()),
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
            project_id: Some(project_proj_common.project_id.as_str()),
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
    let project_proj_api = memory_v2::project(&conn, "proj_api");

    upsert_project(&conn, project_proj_api.project_id.as_str(), "api-gateway").unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(project_proj_api.project_id.as_str()),
        "Installing the migration tool",
        "Run the tool before deployment.",
        &["database"],
    )
    .unwrap();

    let page = execute_search_v2(
        &conn,
        &SearchOptions {
            query: "install",
            project_id: Some(project_proj_api.project_id.as_str()),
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
        Some(project_proj_api.project_id.as_str())
    );
    assert!(resolve_known_project(&conn, "does-not-exist")
        .unwrap()
        .is_none());
    assert_eq!(list_projects(&conn).unwrap()[0].display_name, "api-gateway");
}
