//! Project isolation and reindexing behavior shared by search and review.

use std::sync::Arc;

use exec_memory_protocol::MemoryScopeKind;
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memoryd::db::queries_candidate_list::list_candidates_for_project;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::DbHandle;
use exec_memoryd::operations::run_full_reindex;
use exec_memoryd::search::searcher::{execute_search_v2, SearchOptions};
use rusqlite::params;
use tempfile::tempdir;

fn database() -> memory_v2::TestDatabase {
    memory_v2::migrated_database()
}

#[test]
fn candidate_filter_never_returns_another_projects_draft() {
    let conn = database();
    for (id, project_id) in [("cand_a", "proj_a"), ("cand_b", "proj_b")] {
        conn.execute(
            "INSERT INTO memory_candidates(
                id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
                status, origin, confidence, content_hash, created_at, relation
             ) VALUES (?1, 'project', ?2, 'Title', 'Body', '', NULL, '[]', 'pending', 'scan', 1.0, ?1, 1, 'new')",
            params![id, project_id],
        )
        .unwrap();
    }

    let candidates = list_candidates_for_project(&conn, None, Some("proj_a"), 20).unwrap();
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].id, "cand_a");
}

#[test]
fn candidate_filter_includes_global_lessons_visible_in_the_selected_project() {
    let conn = database();
    for (id, scope_kind, scope_id) in [
        ("cand_project", "project", Some("proj_a")),
        ("cand_global", "user_global", None),
        ("cand_foreign", "project", Some("proj_b")),
    ] {
        conn.execute(
            "INSERT INTO memory_candidates(
                id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
                status, origin, confidence, content_hash, created_at, relation
             ) VALUES (?1, ?2, ?3, 'Title', 'Body', '', NULL, '[]', 'pending', 'scan', 1.0, ?1, 1, 'new')",
            params![id, scope_kind, scope_id],
        )
        .unwrap();
    }

    let candidates = list_candidates_for_project(&conn, None, Some("proj_a"), 20).unwrap();
    let ids = candidates
        .iter()
        .map(|candidate| candidate.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids.len(), 2);
    assert!(ids.contains(&"cand_project"));
    assert!(ids.contains(&"cand_global"));
}

#[tokio::test]
async fn reindex_preserves_porter_search_tokens_for_active_memories() {
    let temporary = tempdir().unwrap();
    let config = memory_v2::daemon_config(temporary.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let root = temporary.path().to_path_buf();
    db.with_write(move |conn| {
        memory_v2::configure(conn, &root);
        let project = memory_v2::project(conn, "reindex");
        insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(project.project_id.as_str()),
            "Prepare deployment",
            "Verify the environment before release.",
            &["release"],
        )?;
        Ok(())
    })
    .await
    .unwrap();

    run_full_reindex(&db).await.unwrap();
    let page = db
        .with_read(|conn| {
            let id = exec_memoryd::projects::resolve_known_project(conn, "reindex")?.unwrap();
            execute_search_v2(
                conn,
                &SearchOptions {
                    query: "release",
                    project_id: Some(id.as_str()),
                    include_global: false,
                    ..SearchOptions::default()
                },
            )
        })
        .await
        .unwrap();
    assert_eq!(page.results.len(), 1);
}
