//! Trusted repository observations reconnect legacy UUID-scoped Memory rows.

use std::sync::Arc;

use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::MemoryProtocolError;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::health::HealthTracker;
use exec_memoryd::projects::list_projects;
use exec_memoryd::scope::resolve_memory_scope;
use exec_memoryd::server::dispatch::dispatch_op;

#[tokio::test]
async fn observing_a_repository_registers_its_legacy_uuid_alias() {
    let temporary = tempfile::tempdir().unwrap();
    std::fs::create_dir(temporary.path().join(".git")).unwrap();
    let canonical = resolve_memory_scope(temporary.path().to_str().unwrap()).unwrap();
    let db = Arc::new(DbHandle::open(temporary.path().join("memory.db")).unwrap());
    db.with_write(|conn| {
        run_migrations(conn).map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
        conn.execute(
            "INSERT INTO trajectories (id, os_user_namespace, harness_id, native_session_id,
              project_id, workspace_path_hash, started_at, outcome, coverage, title)
             VALUES ('legacy-chat', 'user', 'codex', 'session', 'repository-uuid', 'hash', 1, 'unknown', 'full', 'Chat')",
            [],
        )
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
        Ok(())
    })
    .await
    .unwrap();

    dispatch_op(
        &db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::ObserveProject {
            project_id: canonical.clone(),
            display_name: "Repository".into(),
            legacy_scope_id: Some("repository-uuid".into()),
        },
    )
    .await
    .unwrap();
    db.with_read(move |conn| {
        let projects = list_projects(conn)?;
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].project_id, canonical);
        assert_eq!(projects[0].trajectory_count, 1);
        Ok(())
    })
    .await
    .unwrap();
}
