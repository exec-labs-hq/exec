//! Disposable data, real vendor authentication, and real MCP provider tracing.
use crate::capabilities::{DaemonRequestDiagnostics, QaHarnessSecrets};
use exec_domain::common::bounded_command::run_bounded;
use exec_domain::harness_host::runtime::{HarnessHostRuntime, HarnessRuntimeCapabilities};
use exec_domain::loops::schedule::ScheduleState;
use exec_domain::loops::settings::{LoopSettings, PlanPolicy};
use exec_domain::store::loops::SaveDefinition;
use exec_mcp_hub::{Provider, ToolCall};
use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub(super) const USER: &str = "real-agent-fixture";
pub(super) const LOOP: &str = "real-codex-loop";

pub(super) struct AuditLoops {
    actual: Arc<crate::mcp::LoopsProvider>,
    pub(super) calls: Mutex<Vec<String>>,
}

impl Provider for AuditLoops {
    fn id(&self) -> &str {
        self.actual.id()
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        self.actual.catalog()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        let mut calls = self.calls.lock().unwrap();
        if calls.len() < 64 {
            calls.push(call.tool.clone());
        }
        drop(calls);
        self.actual.call(call)
    }
}

struct Environment(Vec<(&'static str, Option<std::ffi::OsString>)>);
impl Environment {
    fn set(values: &[(&'static str, &Path)]) -> Self {
        let saved = values
            .iter()
            .map(|(name, value)| {
                let old = std::env::var_os(name);
                std::env::set_var(name, value);
                (*name, old)
            })
            .collect();
        Self(saved)
    }
}
impl Drop for Environment {
    fn drop(&mut self) {
        for (name, value) in &self.0 {
            match value {
                Some(value) => std::env::set_var(name, value),
                None => std::env::remove_var(name),
            }
        }
    }
}

pub(super) struct Fixture {
    pub(super) daemon: crate::boot::Daemon,
    shutdown: Arc<crate::supervise::Shutdown>,
    listener: Option<thread::JoinHandle<()>>,
    _environment: Environment,
    _root: tempfile::TempDir,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.daemon.services.harness.shutdown();
        self.shutdown.request();
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

fn git(directory: &Path, args: &[&str]) {
    let mut command = Command::new("git");
    command
        .current_dir(directory)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    let output = run_bounded(command, Duration::from_secs(10), 8192).unwrap();
    assert!(
        output.is_success(),
        "disposable Git fixture failed: {args:?}"
    );
}

fn repository(root: &Path) -> PathBuf {
    let origin = root.join("origin");
    let clone = root.join("repository");
    std::fs::create_dir_all(&origin).unwrap();
    git(&origin, &["init", "-q", "-b", "main"]);
    git(&origin, &["config", "user.name", "Exec test"]);
    git(&origin, &["config", "user.email", "exec@example.test"]);
    std::fs::write(origin.join("fixture.txt"), "Disposable real-agent test.\n").unwrap();
    git(&origin, &["add", "fixture.txt"]);
    git(
        &origin,
        &[
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "-m",
            "Fixture",
        ],
    );
    git(
        root,
        &[
            "clone",
            "-q",
            origin.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    clone
}

pub(super) fn fixture() -> (Fixture, Arc<AuditLoops>, String) {
    assert_eq!(
        std::env::var("EXEC_REAL_AGENT").as_deref(),
        Ok("codex"),
        "set EXEC_REAL_AGENT=codex to authorize the installed vendor CLI test"
    );
    let codex = std::env::var("EXEC_REAL_CODEX")
        .expect("set EXEC_REAL_CODEX to the installed Codex binary");
    assert!(Path::new(&codex).is_absolute());
    let mut status = Command::new(&codex);
    status.args(["login", "status"]);
    assert!(
        run_bounded(status, Duration::from_secs(12), 4096)
            .unwrap()
            .is_success(),
        "installed Codex authentication is unavailable; no login or token copying attempted"
    );
    let stub = PathBuf::from(
        std::env::var_os("EXEC_MCP_COMMAND").expect("set EXEC_MCP_COMMAND to the built exec-mcp"),
    );
    assert!(stub.is_absolute() && stub.is_file());
    let root = tempfile::Builder::new()
        .prefix("exec-real-")
        .tempdir_in("/tmp")
        .unwrap();
    let repo = repository(root.path());
    let socket = root.path().join(crate::mcp::SOCKET_NAME);
    let environment = Environment::set(&[
        ("EXEC_MCP_SOCKET", &socket),
        ("GIT_CONFIG_GLOBAL", Path::new("/dev/null")),
        ("GIT_CONFIG_SYSTEM", Path::new("/dev/null")),
    ]);
    std::fs::create_dir_all(root.path().join("home/.agents")).unwrap();
    let mut daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    let services = &mut daemon.services;
    let store = &services.store;
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('real-agent-fixture','exec@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-real','real-agent-fixture','Disposable','local','placeholder','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('source-real','repo-real','real-agent-fixture','Disposable',1,1,1,'main','placeholder');"
    ).unwrap();
    let path = repo.to_str().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE repositories SET path=?1", [path])
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE threads SET worktree_path=?1", [path])
        .unwrap();
    services.accounts.attest_fixture(Some(USER));
    store
        .set_harness_enabled(USER, "codex", true, services.now_ms())
        .unwrap();
    store
        .set_harness_executable_path(USER, "codex", Some(&codex), services.now_ms())
        .unwrap();
    // Replace the lazy original before its first request: no Keychain lookup.
    services.harness = Arc::new(HarnessHostRuntime::with_capabilities(
        store.clone(),
        services.private_roots.conversations.clone(),
        None,
        "development".into(),
        HarnessRuntimeCapabilities {
            events: services.events.clone(),
            secrets: Arc::new(QaHarnessSecrets),
            request_diagnostics: Arc::new(DaemonRequestDiagnostics),
            worker_capability_revoker: services.delegations.clone(),
            canvas_mcp: Arc::new(exec_domain::harness_host::runtime::NoCanvasMcp),
        },
    ));
    let audit = Arc::new(AuditLoops {
        actual: crate::mcp::LoopsProvider::new(
            store.clone(),
            services.clock.clone(),
            services.events.clone(),
        ),
        calls: Mutex::new(Vec::new()),
    });
    services.mcp.registry().register(audit.clone()).unwrap();
    let summary = format!("real-codex-{}", uuid::Uuid::new_v4());
    let goal = format!("This disposable integration test is complete when you read loop_status and loop_history, then call loop_report with status achieved, summary exactly {summary:?}, and report exactly '# Real Codex\\nThe real installed coding agent read status and history and reported through Exec MCP.'. Do not edit files, run commands, inspect other directories, browse, or delegate. Use only the three Loop tools and then end your turn.");
    let settings = LoopSettings {
        harness_id: Some("codex".into()),
        model_id: std::env::var("EXEC_REAL_CODEX_MODEL").ok(),
        effort: Some("low".into()),
        plan_policy: PlanPolicy::None,
        delete_workspace_on_achieved: false,
    };
    store
        .save_loop_definition(&SaveDefinition {
            user_id: USER,
            loop_id: LOOP,
            repository_id: Some("repo-real"),
            expected_version: None,
            name: "Real Codex proof",
            goal: &goal,
            schedule: None,
            state: ScheduleState::Enabled,
            time_limit_seconds: 300,
            settings: Some(&settings),
            plan_ref: None,
            now_ms: services.now_ms(),
        })
        .unwrap();
    let shutdown = crate::supervise::Shutdown::new();
    let listener = crate::mcp::spawn(socket, services.mcp.clone(), shutdown.clone()).unwrap();
    (
        Fixture {
            daemon,
            shutdown,
            listener: Some(listener),
            _environment: environment,
            _root: root,
        },
        audit,
        summary,
    )
}
