//! Regression tests for REV-020: Truthful source capabilities, MCP config rejection, and historical import metrics.

use exec_memory_protocol::requests::MemoryOp;
use exec_memoryd::db::queries_source::{list_sources, upsert_source};
use exec_memoryd::db::DbHandle;
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::dispatch::dispatch_op;
use std::sync::Arc;
use tempfile::tempdir;

#[tokio::test]
async fn test_source_capabilities_truthfully_report_no_mcp_config() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();

    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let health = Arc::new(HealthTracker::new());

    let src_id = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            upsert_source(
                conn,
                "claude_code",
                "local_filesystem",
                "harness_claude_code",
                true,
                "tools_and_output",
            )
        })
        .await
        .unwrap();

    // 1. Verify list_sources returns can_configure_mcp: false
    let sources = db.with_read(list_sources).await.unwrap();
    let src = sources
        .into_iter()
        .find(|s| s.id == src_id)
        .expect("source exists");
    assert!(
        !src.capabilities.can_configure_mcp,
        "can_configure_mcp must be false"
    );

    // 2. Verify ConfigureSourceMcp returns typed Unsupported result
    let op = MemoryOp::ConfigureSourceMcp {
        source_id: src_id.clone(),
    };
    let res = dispatch_op(&db, &health, op).await.unwrap();

    match res {
        exec_memory_protocol::responses::MemoryResult::ConfigureSourceMcp(
            exec_memory_protocol::types::SourceMcpConfigResult::Unsupported { source_id, reason },
        ) => {
            assert_eq!(source_id, src_id);
            assert!(
                reason.contains("not supported"),
                "Must indicate MCP configuration is not supported: {reason}"
            );
        }
        other => panic!(
            "Expected Unsupported result for ConfigureSourceMcp, got: {:?}",
            other
        ),
    }
}

/// Opening Sources must report already-approved memory tools without a Setup click.
#[tokio::test]
async fn list_sources_reports_memory_tools_status_for_configurable_sources() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());
    config.ensure_directories().unwrap();
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let health = Arc::new(HealthTracker::new());

    let (antigravity, claude) = db
        .with_write(|conn| {
            run_migrations(conn).unwrap();
            let antigravity = upsert_source(
                conn,
                "antigravity",
                "local_filesystem",
                "harness_antigravity",
                true,
                "tools_and_output",
            )?;
            let claude = upsert_source(
                conn,
                "claude_code",
                "local_filesystem",
                "harness_claude_code",
                true,
                "tools_and_output",
            )?;
            Ok((antigravity, claude))
        })
        .await
        .unwrap();

    let res = dispatch_op(&db, &health, MemoryOp::ListSources)
        .await
        .unwrap();
    let exec_memory_protocol::responses::MemoryResult::ListSources(sources) = res else {
        panic!("Expected ListSources");
    };
    let find = |id: &str| sources.iter().find(|s| s.id == id).expect("source exists");
    assert!(
        find(&antigravity).mcp_tools.is_some(),
        "a source that can configure memory tools reports their current status"
    );
    assert!(
        find(&claude).mcp_tools.is_none(),
        "a source without memory-tool setup reports no status"
    );
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
