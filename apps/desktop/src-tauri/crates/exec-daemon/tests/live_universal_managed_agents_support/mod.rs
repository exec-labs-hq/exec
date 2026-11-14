//! Support fixture for live 12-agent managed chat E2E verification over `execd.sock` + SQLite.
#![allow(dead_code)]
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exec_daemon::boot::{boot_with_config, DaemonBootConfig};
use exec_daemon::client::{connect_with, ConnectionOptions, DaemonClient, DaemonClientError};
use exec_daemon::supervise::Shutdown;
use exec_daemon::wire::WirePrincipal;
use serde_json::{json, Value};

pub struct LiveQaDaemon {
    pub root: PathBuf,
    pub client: DaemonClient,
    shutdown: std::sync::Arc<Shutdown>,
    server: Option<JoinHandle<()>>,
    _root: tempfile::TempDir,
}

impl LiveQaDaemon {
    pub fn boot_for_project() -> Self {
        let home = Path::new(&std::env::var("HOME").expect("HOME required")).to_path_buf();
        let temporary = create_qa_root();
        let root = temporary.path().to_owned();
        let data_root = root.join("d");
        let worktree = root.join("project");
        std::fs::create_dir_all(&data_root).unwrap();
        std::fs::set_permissions(&root, std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .unwrap();
        std::fs::set_permissions(
            &data_root,
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .unwrap();
        std::env::set_var("EXEC_MCP_SOCKET", data_root.join("mcp.sock"));
        std::fs::create_dir_all(&worktree).unwrap();
        init_git_repo(&worktree);
        let priv_dir =
            exec_daemon::accounts::private_file::PrivateDirectory::open(&data_root).unwrap();
        priv_dir.write("active-account.epoch", b"1", 64).unwrap();
        priv_dir
            .write(
                "active-account.json",
                br#"{"version":1,"epoch":1,"user_id":"user-1"}"#,
                1024,
            )
            .unwrap();
        let daemon =
            boot_with_config(&DaemonBootConfig::new(data_root, home)).expect("boot_with_config");
        let socket_path = daemon.socket_path.clone();
        let token = daemon.token.value().to_owned();
        seed_project_thread(&daemon.services.store, &worktree);
        let shutdown = Shutdown::new();
        let serve_shutdown = shutdown.clone();
        let server = thread::spawn(move || {
            exec_daemon::transport::local::serve(daemon, serve_shutdown).expect("serve socket");
        });
        let wait_until = Instant::now() + Duration::from_secs(5);
        while std::os::unix::net::UnixStream::connect(&socket_path).is_err() {
            assert!(Instant::now() < wait_until, "socket timeout");
            thread::sleep(Duration::from_millis(15));
        }
        let mut opts = ConnectionOptions::signed_in(WirePrincipal {
            user_id: "user-1".into(),
            user: None,
            organization_id: None,
            organization_role: None,
        });
        opts.session_epoch = 1;
        let client = connect_with(&socket_path, &token, opts).expect("connect DaemonClient");
        Self {
            root,
            client,
            shutdown,
            server: Some(server),
            _root: temporary,
        }
    }
}

impl Drop for LiveQaDaemon {
    fn drop(&mut self) {
        self.shutdown.request();
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

fn init_git_repo(worktree: &Path) {
    let run = |args: &[&str]| {
        let ok = Command::new("/usr/bin/git")
            .args(args)
            .current_dir(worktree)
            .env("GIT_AUTHOR_NAME", "Exec QA")
            .env("GIT_AUTHOR_EMAIL", "qa@exec.local")
            .env("GIT_COMMITTER_NAME", "Exec QA")
            .env("GIT_COMMITTER_EMAIL", "qa@exec.local")
            .status()
            .expect("git")
            .success();
        assert!(ok, "git {args:?} failed");
    };
    run(&["init", "-b", "main"]);
    std::fs::write(worktree.join("README.md"), "# Exec Live Verification\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init"]);
}

fn seed_project_thread(store: &exec_domain::store::Store, worktree: &Path) {
    let path = worktree.to_string_lossy().into_owned();
    let conn = store.lock_connection().unwrap();
    conn.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','qa@exec.local',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','ExecProject','local','/tmp/placeholder','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,kind,state,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','Main','repository','active',1,1,1,'main','/tmp/placeholder');",
    )
    .unwrap();
    conn.execute("UPDATE repositories SET path=?1 WHERE id='repo-1'", [&path])
        .unwrap();
    conn.execute(
        "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
        [&path],
    )
    .unwrap();
}

pub fn wait_for_turn_settled(
    client: &DaemonClient,
    conversation_id: &str,
    timeout_secs: u64,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        let snap = client
            .call(
                "harness_conversation_open",
                json!({ "conversation_id": conversation_id }),
                &format!("open-{conversation_id}"),
                10_000,
            )
            .expect("harness_conversation_open must succeed");
        let turns = snap["turns"].as_array().cloned().unwrap_or_default();
        if let Some(last) = turns.last() {
            if !last["terminalState"].is_null() {
                return snap;
            }
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for turn settlement on {conversation_id}: {snap}"
        );
        thread::sleep(Duration::from_millis(250));
    }
}

pub fn extract_op_err(err: DaemonClientError) -> (String, String) {
    match err {
        DaemonClientError::Operation(op) => {
            let v = serde_json::to_value(&op).unwrap_or_default();
            let code = v["detail"]["service_error"]["code"]
                .as_str()
                .or_else(|| v["code"].as_str())
                .unwrap_or("unknown")
                .to_owned();
            let msg = v["detail"]["service_error"]["message"]
                .as_str()
                .or_else(|| v["message"].as_str())
                .unwrap_or("")
                .to_owned();
            (code, msg)
        }
        other => ("transport".into(), format!("{other:?}")),
    }
}

fn create_qa_root() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("el").tempdir().unwrap()
}

#[test]
fn live_qa_instances_keep_independent_short_roots() {
    let first = create_qa_root();
    let first_path: &Path = first.as_ref();
    let marker = first_path.join("owned-by-first");
    std::fs::write(&marker, "keep").unwrap();
    let second = create_qa_root();
    let second_path: &Path = second.as_ref();
    assert_ne!(
        first_path, second_path,
        "fixtures must never share or delete each other's roots"
    );
    assert!(marker.exists());
    assert!(second_path.join("d/execd.sock").as_os_str().len() < 104);
    drop(second);
    assert!(marker.exists());
}
