//! Trusted observations register validated checkout roots without historical aliases.
use exec_memory_protocol::{MemoryOp, MemoryProtocolError};
use exec_memoryd::{db::DbHandle, health::HealthTracker, server::dispatch::dispatch_op};
use std::sync::Arc;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[tokio::test]
async fn observing_a_repository_registers_its_verified_root() {
    let temporary = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(temporary.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let fixture = temporary.path().to_path_buf();
    let context = db
        .with_write(move |conn| {
            memory_v2::configure(conn, &fixture);
            let context = memory_v2::project(conn, "repository");
            conn.execute("DELETE FROM memory_project_roots", [])
                .unwrap();
            Ok(context)
        })
        .await
        .unwrap();
    dispatch_op(
        &db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::ObserveProject {
            project_id: context.project_id.clone(),
            display_name: "Repository".into(),
            legacy_scope_id: Some("discarded-development-uuid".into()),
            root_path: Some(context.root_path.clone()),
        },
    )
    .await
    .unwrap();
    db.with_read(move |conn| {
        assert_eq!(
            exec_memoryd::projects::known_roots(conn, &context.project_id)?,
            vec![context.root_path]
        );
        let aliases: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='memory_scope_aliases'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(aliases, 0);
        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn observing_a_root_with_another_project_identity_is_refused() {
    let temporary = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(temporary.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let fixture = temporary.path().to_path_buf();
    let (one, two) = db
        .with_write(move |conn| {
            memory_v2::configure(conn, &fixture);
            Ok((
                memory_v2::project(conn, "one"),
                memory_v2::project(conn, "two"),
            ))
        })
        .await
        .unwrap();
    let error = dispatch_op(
        &db,
        &Arc::new(HealthTracker::new()),
        MemoryOp::ObserveProject {
            project_id: one.project_id,
            display_name: "Repository".into(),
            legacy_scope_id: None,
            root_path: Some(two.root_path),
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(error, MemoryProtocolError::Unauthorized(_)));
}
