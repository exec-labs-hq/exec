use super::*;
use crate::capabilities::SessionControl;
use crate::wire::WireShellEffect;
use exec_domain::store::mcp_clients::{ExternalPolicy, NewMcpClient, OpenExternalSession};
use exec_domain::{auth_session::AuthSessionPort, VerifiedPrincipal};
use serde_json::json;

struct Control;
impl SessionControl for Control {
    fn request_credential(&self, _: String, _: u64, _: i64) -> bool {
        false
    }
    fn request_shell_effect(&self, _: String, _: u64, _: WireShellEffect) -> bool {
        false
    }
}
fn principal(user: &str) -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: user.into(),
        organization_id: None,
        organization_role: None,
    }
}
struct Fixture {
    daemon: crate::boot::Daemon,
    _root: tempfile::TempDir,
    receipt: String,
}
fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let path = std::fs::canonicalize(root.path())
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let daemon = crate::boot::boot(&root.path().join("data")).unwrap();
    let services = &daemon.services;
    services.store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@test',1,1),('user-2','b@test',1,1);
        INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo','user-1','Exec','local','/tmp/unused','main',1,1);
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread','repo','user-1','Chat',1,1,1,'main','/tmp/unused');").unwrap();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE threads SET worktree_path=?1", [&path])
        .unwrap();
    services.accounts.attest_fixture(Some("user-1"));
    let epoch = services.accounts.current_account().unwrap().unwrap().epoch;
    services.session.bind(
        "native-original".into(),
        Some(principal("user-1")),
        1,
        Arc::new(Control),
    );
    let now = services.now_ms();
    let policy = ExternalPolicy {
        toolsets: vec!["swarm".into()],
        allow_write: false,
        allow_external: false,
        personal_memory: false,
    };
    services
        .store
        .mcp_client_create(NewMcpClient {
            connection_id: "connection-original".into(),
            credential_hash: "a".repeat(64),
            user_id: "user-1".into(),
            organization_id: "".into(),
            account_epoch: epoch,
            label: "IDE".into(),
            client_kind: "other".into(),
            project_id: "repo".into(),
            thread_id: "thread".into(),
            workspace_path: path.clone(),
            policy: policy.clone(),
            expires_at_ms: now + 100_000,
            now_ms: now,
        })
        .unwrap();
    let session = services
        .store
        .open_external_session(OpenExternalSession {
            connection_id: "connection-original".into(),
            credential_hash: "a".repeat(64),
            user_id: "user-1".into(),
            organization_id: "".into(),
            account_epoch: epoch,
            workspace_path: path,
            requested_policy: policy,
            now_ms: now,
        })
        .unwrap();
    let receipt = services
        .store
        .retain_external_mcp_work(&session.session_id, "native-original", "user-1", epoch, now)
        .unwrap();
    Fixture {
        daemon,
        _root: root,
        receipt,
    }
}
fn call(fixture: &Fixture, connection: &str, operation: &str) -> exec_protocol::UnaryResponse {
    let request:UnaryRequest=serde_json::from_value(json!({"t":"request","correlation_id":"cleanup-test","version":i64::from(EXEC_PROTOCOL_VERSION),"deadline_ms":5000,"idempotency_key":"cleanup-test","operation":{"name":operation,"payload":{"receipt_id":fixture.receipt}}})).unwrap();
    let job = ConnectionJob {
        request: ConnectionRequest::Unary(request.clone()),
        received_at: Instant::now(),
        connection_id: connection.into(),
        subscriber_id: connection.into(),
        principal: PrincipalSource::LocalSession,
        class: crate::transport::policy::ConnectionClass::LocalNative,
    };
    unary_response(&fixture.daemon.services, &job, &request)
}
#[test]
fn original_native_owner_can_finish_actual_work_after_account_switch() {
    let fixture = fixture();
    let services = &fixture.daemon.services;
    services.accounts.attest_fixture(Some("user-2"));
    services
        .session
        .update("native-original", 2, Some(principal("user-2")));
    assert!(matches!(
        call(&fixture, "native-original", "finish_mcp_work"),
        exec_protocol::UnaryResponse::Success(_)
    ));
}
#[test]
fn signed_out_native_cleanup_does_not_authorize_other_operations_or_foreign_receipts() {
    let fixture = fixture();
    let services = &fixture.daemon.services;
    services.accounts.attest_fixture(None);
    services.session.update("native-original", 2, None);
    assert!(matches!(
        call(&fixture, "native-foreign", "finish_mcp_work"),
        exec_protocol::UnaryResponse::Failure(_)
    ));
    assert!(matches!(
        call(&fixture, "native-original", "mcp_client_list"),
        exec_protocol::UnaryResponse::Failure(_)
    ));
    assert!(matches!(
        call(&fixture, "native-original", "finish_mcp_work"),
        exec_protocol::UnaryResponse::Success(_)
    ));
}
