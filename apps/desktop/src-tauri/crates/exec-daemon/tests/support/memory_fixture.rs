#![allow(dead_code)]
//! MCP integration fixture with real registered roots and authoritative notes.
use exec_daemon::memory::{MemoryManager, MemoryProvider};
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_memory_protocol::types::*;
use exec_memoryd::{
    config::MemoryConfig,
    db::{run_runtime_migrations as run_migrations, DbHandle},
    health::HealthTracker,
    server::run_query_server,
    shutdown::ShutdownSignal,
};
use std::{fs, sync::Arc, time::Instant};

pub struct MemoryTestFixture {
    pub db: Arc<DbHandle>,
    pub provider: Arc<MemoryProvider>,
    pub manager: MemoryManager,
    pub global_id: String,
    pub proj_a_id: String,
    pub proj_b_id: String,
    pub project_a: String,
    pub project_b: String,
    pub root_a: String,
    pub root_b: String,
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
        deadline: Instant::now() + std::time::Duration::from_secs(60),
    }
}
fn checkout(root: &std::path::Path, name: &str) -> (String, String) {
    let path = root.join(name);
    fs::create_dir_all(path.join(".git")).unwrap();
    fs::write(
        path.join(".git/config"),
        format!("[remote \"origin\"]\nurl = https://github.com/exec-fixtures/{name}.git\n"),
    )
    .unwrap();
    let path = path.to_string_lossy().into_owned();
    let project = exec_memoryd::scope::resolve_memory_scope(&path).unwrap();
    (path, project)
}
impl MemoryTestFixture {
    pub async fn setup() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap();
        let (root_a, project_a) = checkout(&root, "proj_a");
        let (root_b, project_b) = checkout(&root, "proj_b");
        let mut config = MemoryConfig::new(root.join("memory"));
        config.notes_root = root.join("notes");
        config.home_dir = Some(root.clone());
        config.ensure_directories().unwrap();
        let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
        let a = project_a.clone();
        let b = project_b.clone();
        let ra = root_a.clone();
        let rb = root_b.clone();
        let notes = config.notes_root.clone();
        let recovery = config.recovery_dir.clone();
        let (global_id, proj_a_id, proj_b_id, traj_b_id) = db
            .with_write(move |conn| {
                run_migrations(conn).unwrap();
                exec_memoryd::db::note_runtime::configure(conn, &notes, &recovery)?;
                for (id, path, name) in [(&a, &ra, "proj_a"), (&b, &rb, "proj_b")] {
                    exec_memoryd::projects::upsert_project(conn, id, name)?;
                    exec_memoryd::projects::register_project_root(conn, id, path)?;
                }
                let global = exec_memoryd::db::queries_memory::insert_memory_text(
                    conn,
                    MemoryScopeKind::UserGlobal,
                    None,
                    "Global Workflow Guideline",
                    "Universal rule for coding across all workspaces",
                    &[],
                )?;
                let project_a = exec_memoryd::db::queries_memory::insert_memory_text(
                    conn,
                    MemoryScopeKind::Project,
                    Some(&a),
                    "Project A Secret Config",
                    "Confidential database schema for Project A",
                    &[],
                )?;
                let project_b = exec_memoryd::db::queries_memory::insert_memory_text(
                    conn,
                    MemoryScopeKind::Project,
                    Some(&b),
                    "Project B Architecture Plan",
                    "Confidential internal design for Project B",
                    &[],
                )?;
                let trajectory = exec_memoryd::db::queries_trajectory::insert_or_get_trajectory(
                    conn,
                    "user",
                    "codex",
                    "session_a",
                    Some(&b),
                    "fixture-path",
                    1,
                    "full_auto",
                    "Project B trajectory",
                )?;
                Ok((global.id, project_a.id, project_b.id, trajectory.id))
            })
            .await
            .unwrap();
        let manager = MemoryManager::new(&root.join("memory"));
        let socket = manager.query_socket().to_path_buf();
        let shutdown_signal = ShutdownSignal::new();
        let server_socket = socket.clone();
        let server_db = db.clone();
        let signal = shutdown_signal.clone();
        tokio::spawn(async move {
            let _ = run_query_server(
                &server_socket,
                server_db,
                Arc::new(HealthTracker::new()),
                signal,
            )
            .await;
        });
        for _ in 0..50 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(socket.exists());
        let provider =
            MemoryProvider::new(manager.clone(), tokio::runtime::Handle::current(), None);
        provider.session_started("session_a", Some(&project_a), Some(&root_a), Some("codex"));
        provider.session_started(
            "session_b",
            Some(&project_b),
            Some(&root_b),
            Some("claude_code"),
        );
        Self {
            db,
            provider,
            manager,
            global_id,
            proj_a_id,
            proj_b_id,
            project_a,
            project_b,
            root_a,
            root_b,
            traj_b_id,
            shutdown_signal,
            _tmp: tmp,
        }
    }
}
