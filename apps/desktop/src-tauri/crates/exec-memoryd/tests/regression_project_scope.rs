//! Regression tests for REV-026 and REV-043: Project scope resolution and authorization.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tempfile::tempdir;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::types::MemoryScopeKind;
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::queries_memory::{get_memory, insert_memory_text};
use exec_memoryd::db::queries_processing::get_processing_status;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::health::HealthTracker;
use exec_memoryd::projects::list_projects;
use exec_memoryd::scope::resolve_memory_scope;
use exec_memoryd::server::dispatch::dispatch_op;

fn setup_mock_repo(tmp: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let main_repo = tmp.join("main-repo");
    let git_dir = main_repo.join(".git");
    fs::create_dir_all(&git_dir).unwrap();

    let wt1 = tmp.join("worktree-1");
    let wt2 = tmp.join("worktree-2");
    fs::create_dir_all(&wt1).unwrap();
    fs::create_dir_all(&wt2).unwrap();

    let wt1_meta = git_dir.join("worktrees").join("wt1");
    let wt2_meta = git_dir.join("worktrees").join("wt2");
    fs::create_dir_all(&wt1_meta).unwrap();
    fs::create_dir_all(&wt2_meta).unwrap();

    fs::write(wt1_meta.join("commondir"), "../..\n").unwrap();
    fs::write(wt2_meta.join("commondir"), "../..\n").unwrap();

    fs::write(
        wt1.join(".git"),
        format!("gitdir: {}\n", wt1_meta.display()),
    )
    .unwrap();
    fs::write(
        wt2.join(".git"),
        format!("gitdir: {}\n", wt2_meta.display()),
    )
    .unwrap();

    (main_repo, wt1, wt2)
}

#[tokio::test]
async fn test_get_memory_project_scope_isolation() {
    let tmp = tempdir().unwrap();
    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();

    let (mem_proj_a, mem_global) = db
        .with_write(|conn| {
            let p_a = insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some("proj_A"),
                "Project A DB Connection",
                "postgres://user:pass@localhost:5432/proj_a",
                &[],
            )?;

            let g = insert_memory_text(
                conn,
                MemoryScopeKind::UserGlobal,
                None,
                "Global CI Workflow",
                "Always run cargo check before push",
                &[],
            )?;

            Ok((p_a, g))
        })
        .await
        .unwrap();

    let id_a = mem_proj_a.id.clone();
    let id_g = mem_global.id.clone();

    // Direct query tests
    db.with_read(move |conn| {
        let cross_res = get_memory(conn, &id_a, Some("proj_B"));
        assert!(matches!(cross_res, Err(MemoryProtocolError::NotFound(_))));

        let own_res = get_memory(conn, &id_a, Some("proj_A"));
        assert!(own_res.is_ok());
        assert_eq!(own_res.unwrap().id, id_a);

        let global_res = get_memory(conn, &id_g, Some("proj_B"));
        assert!(global_res.is_ok());
        assert_eq!(global_res.unwrap().id, id_g);
        Ok(())
    })
    .await
    .unwrap();

    // Dispatch tests via MemoryOp
    let health = Arc::new(HealthTracker::new());
    let op_denied = MemoryOp::GetMemory {
        memory_id: mem_proj_a.id.clone(),
        project_id: Some("proj_B".into()),
    };
    let res_denied = dispatch_op(&db, &health, op_denied).await;
    assert!(matches!(res_denied, Err(MemoryProtocolError::NotFound(_))));

    let op_allowed = MemoryOp::GetMemory {
        memory_id: mem_proj_a.id.clone(),
        project_id: Some("proj_A".into()),
    };
    let res_allowed = dispatch_op(&db, &health, op_allowed).await;
    assert!(res_allowed.is_ok());
}

#[test]
fn test_repo_root_and_two_worktrees_resolve_to_same_scope() {
    let tmp = tempdir().unwrap();
    let (main_repo, wt1, wt2) = setup_mock_repo(tmp.path());
    let s_main = resolve_memory_scope(main_repo.to_str().unwrap()).unwrap();
    let s_wt1 = resolve_memory_scope(wt1.to_str().unwrap()).unwrap();
    let s_wt2 = resolve_memory_scope(wt2.to_str().unwrap()).unwrap();

    assert!(s_main.starts_with("proj_"));
    assert_eq!(s_main, s_wt1, "Worktree 1 must match main repo scope");
    assert_eq!(s_main, s_wt2, "Worktree 2 must match main repo scope");
}

#[test]
fn legacy_repository_uuid_is_grouped_with_its_canonical_project() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some("proj_canonical"),
        "Release checklist",
        "Run the lockfile check.",
        &[],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO trajectories (id, os_user_namespace, harness_id, native_session_id,
          project_id, workspace_path_hash, started_at, outcome, coverage, title)
         VALUES ('chat-legacy', 'user', 'codex', 'session-legacy', 'legacy-uuid', 'hash', 1, 'unknown', 'full', 'Chat')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sync_queue (id, work_kind, subject_id, reason, status, created_at, updated_at)
         VALUES ('job-legacy', 'curate_trajectory', 'chat-legacy', 'test', 'queued', 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at)
         VALUES ('legacy-uuid', 'proj_canonical', 1)",
        [],
    )
    .unwrap();

    let projects = list_projects(&conn).unwrap();
    assert_eq!(
        projects.len(),
        1,
        "a repository must have one Memory project"
    );
    assert_eq!(projects[0].project_id, "proj_canonical");
    assert_eq!(projects[0].memory_count, 1);
    assert_eq!(projects[0].trajectory_count, 1);
    let processing = get_processing_status(&conn, Some("proj_canonical")).unwrap();
    assert_eq!(processing.counts.queued, 1);
    assert_eq!(processing.items[0].id, "job-legacy");
}

#[test]
fn test_historical_path_managed_worktree_and_child_cwd_resolve_to_same_scope() {
    let tmp = tempdir().unwrap();
    let (main_repo, wt1, wt2) = setup_mock_repo(tmp.path());
    let hist_file = main_repo.join("src").join("main.rs");
    fs::create_dir_all(hist_file.parent().unwrap()).unwrap();
    fs::write(&hist_file, "// code").unwrap();

    let child_cwd = wt2.join("nested").join("deep");
    fs::create_dir_all(&child_cwd).unwrap();

    let s_hist = resolve_memory_scope(hist_file.to_str().unwrap()).unwrap();
    let s_wt = resolve_memory_scope(wt1.to_str().unwrap()).unwrap();
    let s_cwd = resolve_memory_scope(child_cwd.to_str().unwrap()).unwrap();

    assert_eq!(
        s_hist, s_wt,
        "Historical file path must match worktree scope"
    );
    assert_eq!(s_hist, s_cwd, "Child cwd must match worktree scope");
}

#[tokio::test]
async fn test_legacy_path_scoped_row_visible_after_migration() {
    let tmp = tempdir().unwrap();
    let (main_repo, _, _) = setup_mock_repo(tmp.path());
    let legacy_path = main_repo.to_str().unwrap().to_string();
    let canonical = resolve_memory_scope(&legacy_path).unwrap();

    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());

    db.with_write({
        let legacy_path = legacy_path.clone();
        move |conn| {
            run_migrations(conn).unwrap();
            conn.execute(
                "INSERT INTO memories (id, scope_kind, scope_id, title, body, status, content_hash, created_at, updated_at)
                 VALUES ('mem_legacy', 'project', ?1, 'Legacy Title', 'Body', 'active', 'hash', 100, 100)",
                rusqlite::params![legacy_path],
            )
            .unwrap();
            exec_memoryd::db::migrate::migrate_legacy_scopes(conn).unwrap();
            Ok(())
        }
    })
    .await
    .unwrap();

    db.with_read(move |conn| {
        let by_legacy = get_memory(conn, "mem_legacy", Some(&legacy_path)).unwrap();
        assert_eq!(by_legacy.id, "mem_legacy");
        let by_canonical = get_memory(conn, "mem_legacy", Some(&canonical)).unwrap();
        assert_eq!(by_canonical.id, "mem_legacy");
        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_terminal_outside_repo_cannot_access_project_memory() {
    let tmp = tempdir().unwrap();
    let outside_dir = tmp.path().join("outside");
    fs::create_dir_all(&outside_dir).unwrap();
    assert_eq!(resolve_memory_scope(outside_dir.to_str().unwrap()), None);

    let (main_repo, _, _) = setup_mock_repo(tmp.path());
    let canonical = resolve_memory_scope(main_repo.to_str().unwrap()).unwrap();

    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());

    let mem = db
        .with_write({
            let canonical = canonical.clone();
            move |conn| {
                run_migrations(conn).unwrap();
                insert_memory_text(
                    conn,
                    MemoryScopeKind::Project,
                    Some(&canonical),
                    "Secret Project Knowledge",
                    "Sensitive project data",
                    &[],
                )
            }
        })
        .await
        .unwrap();

    db.with_read({
        let mem_id = mem.id.clone();
        let outside_path = outside_dir.to_str().unwrap().to_string();
        move |conn| {
            let res_none = get_memory(conn, &mem_id, None);
            assert!(matches!(res_none, Err(MemoryProtocolError::NotFound(_))));

            let res_outside = get_memory(conn, &mem_id, Some(&outside_path));
            assert!(matches!(res_outside, Err(MemoryProtocolError::NotFound(_))));
            Ok(())
        }
    })
    .await
    .unwrap();
}
