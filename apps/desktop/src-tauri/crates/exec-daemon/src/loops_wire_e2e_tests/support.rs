//! Shared live Unix-socket `execd` test harness for Loops wire integration tests.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::client::{connect, DaemonClient, DaemonClientError};
use crate::supervise::Shutdown;
use crate::wire::WirePrincipal;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub(super) struct LiveDaemon {
    root: PathBuf,
    pub(super) worktree: PathBuf,
    socket_path: PathBuf,
    token: String,
    pub(super) store: std::sync::Arc<exec_domain::store::Store>,
    pub(super) services: crate::services::Services,
    shutdown: std::sync::Arc<Shutdown>,
    server: Option<thread::JoinHandle<()>>,
}

impl LiveDaemon {
    pub(super) fn boot() -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("execd-loops-wire-{}-{id}", std::process::id()));
        let worktree = root.join("repo-worktree");
        std::fs::create_dir_all(&worktree).unwrap();
        init_git_repo(&worktree);

        let daemon = crate::boot::boot(&root).expect("boot daemon");
        let socket_path = daemon.socket_path.clone();
        let token = daemon.token.value().to_owned();
        let store = daemon.services.store.clone();
        let services = daemon.services.clone();
        seed_user_and_repo(&store, &worktree);

        let shutdown = Shutdown::new();
        let serve_shutdown = shutdown.clone();
        let server = thread::spawn(move || {
            crate::transport::local::serve(daemon, serve_shutdown).expect("serve socket");
        });
        wait_for_socket(&socket_path);
        Self {
            root,
            worktree,
            socket_path,
            token,
            store,
            services,
            shutdown,
            server: Some(server),
        }
    }

    pub(super) fn socket_path(&self) -> &Path {
        &self.socket_path
    }

    pub(super) fn token(&self) -> &str {
        &self.token
    }

    pub(super) fn connect(&self, user_id: &str) -> DaemonClient {
        connect(
            &self.socket_path,
            &self.token,
            WirePrincipal {
                user_id: user_id.into(),
                user: None,
                organization_id: None,
                organization_role: None,
            },
        )
        .expect("connect local client")
    }
}

impl Drop for LiveDaemon {
    fn drop(&mut self) {
        self.shutdown.request();
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn init_git_repo(worktree: &Path) {
    let run = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(worktree)
            .env("GIT_AUTHOR_NAME", "Exec Test")
            .env("GIT_AUTHOR_EMAIL", "test@exec.local")
            .env("GIT_COMMITTER_NAME", "Exec Test")
            .env("GIT_COMMITTER_EMAIL", "test@exec.local")
            .status()
            .expect("git command");
        assert!(status.success(), "git {args:?} failed");
    };
    run(&["init", "-b", "main"]);
    std::fs::write(worktree.join("README.md"), "# Exec\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init"]);
}

fn seed_user_and_repo(store: &exec_domain::store::Store, worktree: &Path) {
    let path = worktree.to_string_lossy().into_owned();
    let conn = store.lock_connection().unwrap();
    conn.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','u1@exec.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local','/tmp/placeholder','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,kind,state,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','Main','repository','active',1,1,1,'main','/tmp/placeholder');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('conv-1','thread-1','user-1','Main','codex',1,1);",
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

fn wait_for_socket(path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!(
        "daemon socket did not become connectable: {}",
        path.display()
    );
}

pub(super) fn op_error_code(err: DaemonClientError) -> String {
    match err {
        DaemonClientError::Operation(e) => serde_json::to_value(&e)
            .ok()
            .and_then(|v| {
                v["detail"]["service_error"]["code"]
                    .as_str()
                    .or_else(|| v["code"].as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_default(),
        other => panic!("expected operation error, got {other:?}"),
    }
}
