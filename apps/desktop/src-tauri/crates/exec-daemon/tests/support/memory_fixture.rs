#![allow(dead_code)]

//! Shared test fixture for MCP memory provider integration tests.

use std::fs;
use std::sync::Arc;
use std::time::Instant;
use tempfile::tempdir;

use exec_daemon::memory::{MemoryManager, MemoryProvider};
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_memory_protocol::types::*;
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::queries_memory::insert_memory_text;
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::db::{run_migrations, DbHandle};
use exec_memoryd::health::HealthTracker;
use exec_memoryd::server::run_query_server;
use exec_memoryd::shutdown::ShutdownSignal;

pub struct MemoryTestFixture {
    pub db: Arc<DbHandle>,
    pub provider: Arc<MemoryProvider>,
    pub manager: MemoryManager,
    pub global_id: String,
    pub proj_a_id: String,
    pub proj_b_id: String,
    pub traj_b_id: String,
    pub shutdown_signal: ShutdownSignal,
    _tmp: tempfile::TempDir,
}

pub fn make_call(session: &str, tool: &str, arguments: serde_json::Value) -> ToolCall {
    ToolCall {
        call_id: "test_call".into(),
        session: session.into(),
        tool: tool.into(),
        principal: Principal::LocalUser,
        arguments,
        deadline: Instant::now() + std::time::Duration::from_secs(10),
    }
}

impl MemoryTestFixture {
    pub async fn setup() -> Self {
        let tmp = tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap();
        let config = MemoryConfig::new(root.join("memory"));
        config.ensure_directories().unwrap();

        let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
        db.with_write(|conn| {
            run_migrations(conn).unwrap();

            // 1. Seed global memory
            insert_memory_text(
                conn,
                MemoryScopeKind::UserGlobal,
                None,
                "Global Workflow Guideline",
                "Universal rule for coding across all workspaces",
                &[],
            )
            .unwrap();

            // 2. Seed project A memory
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some("proj_a"),
                "Project A Secret Config",
                "Confidential database credentials and schema for Project A",
                &[],
            )
            .unwrap();

            // The session identifier is deliberately bound to project A below.
            // An outcome lookup must still refuse this project B trajectory.
            insert_or_get_trajectory(
                conn,
                "user",
                "codex",
                "session_a",
                Some("proj_b"),
                "fixture-path",
                1,
                "full_auto",
                "Project B trajectory",
            )
            .unwrap();

            // 3. Seed project B memory
            insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some("proj_b"),
                "Project B Architecture Plan",
                "Confidential internal design and proprietary tokens for Project B",
                &[],
            )
            .unwrap();

            Ok(())
        })
        .await
        .unwrap();

        // Fetch memory IDs
        let (global_id, proj_a_id, proj_b_id) = db
            .with_read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT id, scope_id FROM memories ORDER BY created_at ASC")
                    .unwrap();
                let rows = stmt
                    .query_map([], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                    })
                    .unwrap();
                let mut g = String::new();
                let mut a = String::new();
                let mut b = String::new();
                for r in rows.flatten() {
                    if r.1.is_none() {
                        g = r.0;
                    } else if r.1.as_deref() == Some("proj_a") {
                        a = r.0;
                    } else if r.1.as_deref() == Some("proj_b") {
                        b = r.0;
                    }
                }
                Ok((g, a, b))
            })
            .await
            .unwrap();
        let traj_b_id = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT id FROM trajectories WHERE native_session_id = 'session_a' AND project_id = 'proj_b'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| exec_memory_protocol::MemoryProtocolError::Internal(error.to_string()))
            })
            .await
            .unwrap();

        let manager = MemoryManager::new(&root.join("memory"));
        let socket_path = manager.query_socket().to_path_buf();
        let shutdown_signal = ShutdownSignal::new();
        let health = Arc::new(HealthTracker::new());

        let srv_socket = socket_path.clone();
        let srv_db = db.clone();
        let srv_health = health.clone();
        let srv_shutdown = shutdown_signal.clone();
        tokio::spawn(async move {
            let _ = run_query_server(&srv_socket, srv_db, srv_health, srv_shutdown).await;
        });

        // Wait briefly for socket binding
        for _ in 0..50 {
            if socket_path.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(socket_path.exists(), "Socket must be bound");

        let provider =
            MemoryProvider::new(manager.clone(), tokio::runtime::Handle::current(), None);

        // Bind sessions via Provider lifecycle contract
        provider.session_started("session_a", Some("proj_a"), None, Some("codex"));
        provider.session_started("session_b", Some("proj_b"), None, Some("claude_code"));
        // "session_unbound" is deliberately not bound to any project

        Self {
            db,
            provider,
            manager,
            global_id,
            proj_a_id,
            proj_b_id,
            traj_b_id,
            shutdown_signal,
            _tmp: tmp,
        }
    }
}
