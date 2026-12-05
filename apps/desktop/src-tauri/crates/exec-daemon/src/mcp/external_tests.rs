use super::external::{credential_hash, ExternalAuthority};
use crate::{
    accounts::AccountAuthority,
    capabilities::{SessionAuthority, SessionControl},
    wire::WireShellEffect,
};
use exec_domain::{
    auth_session::AuthSessionPort,
    store::{mcp_clients::NewMcpClient, Store},
    Clock, SystemClock, VerifiedPrincipal,
};
use exec_mcp_protocol::external::{ExternalPolicy, ExternalRequest};
use std::sync::Arc;

struct Control;
impl SessionControl for Control {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}
struct Fixture {
    _root: tempfile::TempDir,
    store: Arc<Store>,
    native: Arc<SessionAuthority>,
    authority: Arc<ExternalAuthority>,
    request: ExternalRequest,
    now: i64,
}
impl Fixture {
    fn new(toolsets: &[&str]) -> Self {
        Self::with_storage(toolsets, false)
    }

    fn with_storage(toolsets: &[&str], on_disk: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        let path = root
            .path()
            .canonicalize()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        let store = Arc::new(if on_disk {
            Store::open(&root.path().join("exec.db")).unwrap()
        } else {
            Store::open_in_memory().unwrap()
        });
        {
            let connection = store.lock_connection().unwrap();
            connection.execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@test',1,1);
              INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                VALUES('p','u','Project','local','/unused','main',1,1);
              INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                VALUES('t','p','u','Main',1,1,1,'main','/unused');").unwrap();
            connection
                .execute("UPDATE threads SET worktree_path=?1 WHERE id='t'", [&path])
                .unwrap();
            connection
                .execute("UPDATE repositories SET path=?1 WHERE id='p'", [&path])
                .unwrap();
        }
        let accounts = if on_disk {
            let path = root.path().canonicalize().unwrap();
            crate::accounts::publish_native_account(&path, Some("u")).unwrap();
            AccountAuthority::open(&path, store.clone())
        } else {
            let accounts = AccountAuthority::fixture(store.clone());
            accounts.attest_fixture(Some("u"));
            accounts
        };
        let account = accounts.current_account().unwrap().unwrap();
        let native = SessionAuthority::new();
        native.bind(
            "native".into(),
            Some(VerifiedPrincipal {
                user_id: "u".into(),
            }),
            1,
            Arc::new(Control),
        );
        let clock = Arc::new(SystemClock);
        let now = clock.now_millis();
        let toolsets: Vec<String> = toolsets.iter().map(|set| set.to_string()).collect();
        store
            .mcp_client_create(NewMcpClient {
                connection_id: "mcp_test_client".into(),
                credential_hash: credential_hash("secret"),
                user_id: "u".into(),
                account_epoch: account.epoch,
                label: "Editor".into(),
                client_kind: "generic".into(),
                project_id: "p".into(),
                thread_id: "t".into(),
                workspace_path: path.clone(),
                policy: ExternalPolicy {
                    toolsets: toolsets.clone(),
                    allow_write: true,
                    allow_external: true,
                    personal_memory: false,
                },
                expires_at_ms: now + 60_000,
                now_ms: now,
            })
            .unwrap();
        let authority = ExternalAuthority::new(store.clone(), clock, accounts, native.clone());
        Self {
            _root: root,
            store,
            native,
            authority,
            request: ExternalRequest {
                connection_id: "mcp_test_client".into(),
                workspace_path: path,
                toolsets,
                read_only: false,
            },
            now,
        }
    }
}
#[test]
fn admission_requires_proof_current_native_account_and_the_exact_checkout() {
    let f = Fixture::new(&["browser"]);
    assert!(f.authority.verify(&f.request, "guess").is_none());
    let mut other = f.request.clone();
    other.workspace_path = "/".into();
    assert!(f.authority.verify(&other, "secret").is_none());
    let scope = f.authority.verify(&f.request, "secret").unwrap();
    assert!(f.authority.valid(&scope));
    let mut forged = scope.clone();
    forged.workspace_path = "/".into();
    assert!(!f.authority.valid(&forged));
    f.native.unbind("native");
    assert!(!f.authority.valid(&scope));
    assert!(f.authority.verify(&f.request, "secret").is_none());
}
#[test]
fn narrowed_sessions_recheck_revision_and_expiry() {
    let f = Fixture::new(&["browser"]);
    let mut request = f.request.clone();
    request.read_only = true;
    let scope = f.authority.verify(&request, "secret").unwrap();
    assert!(!scope.policy.allow_write);
    assert!(!scope.policy.allow_external);
    assert!(!scope.policy.personal_memory);
    let mut forged = scope.clone();
    forged.expires_at_ms += 1;
    assert!(!f.authority.valid(&forged));
    f.native.update(
        "native",
        2,
        Some(VerifiedPrincipal {
            user_id: "other".into(),
        }),
    );
    assert!(!f.authority.valid(&scope));
    f.native.update(
        "native",
        3,
        Some(VerifiedPrincipal {
            user_id: "u".into(),
        }),
    );
    f.store
        .mcp_client_revoke("u", "mcp_test_client", f.now + 1)
        .unwrap();
    assert!(!f.authority.valid(&scope));
}
#[test]
fn swarm_admission_owns_a_real_passive_root_without_a_conversation() {
    let f = Fixture::new(&["swarm"]);
    let scope = f.authority.verify(&f.request, "secret").unwrap();
    assert!(scope.run_id.is_some());
    assert!(f.authority.valid(&scope));
    let connection = f.store.lock_connection().unwrap();
    let conversations: i64 = connection
        .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(conversations, 0);
    drop(connection);
    f.authority.ended(&scope);
    assert!(!f.authority.valid(&scope));
}

mod launch_regressions;
