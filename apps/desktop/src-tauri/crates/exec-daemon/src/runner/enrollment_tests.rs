//! Mock Go API enrollment claim, lease renewal, and explicit revocation fencing tests.

use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::auth_session::AuthSessionPort;
use exec_domain::cloud_api::{CloudApiClient, CloudGateway, Request};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::store::Store;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::runtime_fence_test_support::{spawn_fixture_terminal, OwnedPtyCleanup};
use crate::accounts::AccountAuthority;
use crate::capabilities::{DaemonCloudGateway, SessionAuthority};
use crate::runner::{
    claim_enrollment, verify_ed25519_base64, PersistedEnrollment, RenewError, RunnerIdentity,
    RunnerLeaseManager, RunnerWorkloads,
};

#[tokio::test]
async fn runner_enrollment_claim_renew_and_revocation_fence_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let identity = RunnerIdentity::load_or_create(dir.path()).unwrap();
    let pub_key = identity.public_key_base64().to_owned();
    let instance_id = identity.runner_instance_id().to_owned();
    let revoked = Arc::new(AtomicU16::new(0));
    let revoked_srv = revoked.clone();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let (pub_k, inst_id, rev) = (pub_key.clone(), instance_id.clone(), revoked_srv.clone());
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body_str = req.split("\r\n\r\n").nth(1).unwrap_or("{}");
                let body: serde_json::Value = serde_json::from_str(body_str).unwrap_or_default();
                let (status, resp_json) = if req.starts_with("POST /v1/runner/challenges ") {
                    let purpose = body["purpose"].as_str().unwrap_or("claim");
                    (
                        200,
                        serde_json::json!({
                            "challengeId": "rch_1",
                            "nonce": "nonce_xyz",
                            "signingPayload": format!("exec-runner-pop-v1:{purpose}:enr_1:{inst_id}:nonce_xyz"),
                            "expiresAtMs": chrono::Utc::now().timestamp_millis() + 60_000,
                        }),
                    )
                } else if req.starts_with("GET /lease-fixture ") {
                    let expected_lease =
                        req.lines()
                            .filter_map(|line| line.split_once(':'))
                            .any(|(name, value)| {
                                name.eq_ignore_ascii_case("authorization")
                                    && value.trim() == "Bearer exec_rl_claim_token"
                            });
                    (
                        if expected_lease { 200 } else { 401 },
                        serde_json::json!({ "origin": "issuing-api" }),
                    )
                } else if rev.load(Ordering::SeqCst) == 1 {
                    (
                        403,
                        serde_json::json!({"error":{"code":"runner_revoked","message":"revoked","retryable":false}}),
                    )
                } else if rev.load(Ordering::SeqCst) != 0 {
                    (
                        rev.load(Ordering::SeqCst),
                        serde_json::json!({"error":{"code":"unauthorized","message":"renewal failed","retryable":true}}),
                    )
                } else if req.starts_with("POST /v1/runner/claim ")
                    || req.starts_with("POST /v1/runner/renew ")
                {
                    let purpose = if req.contains("/claim ") {
                        "claim"
                    } else {
                        "renew"
                    };
                    let expected =
                        format!("exec-runner-pop-v1:{purpose}:enr_1:{inst_id}:nonce_xyz");
                    let sig = body["signature"].as_str().unwrap_or("");
                    assert!(verify_ed25519_base64(&pub_k, expected.as_bytes(), sig));
                    (
                        200,
                        serde_json::json!({
                            "enrollmentId": "enr_1",
                            "userId": "user_headless_1",
                            "organizationId": (purpose == "claim").then_some("org_1"),
                            "identityGeneration": 1,
                            "leaseToken": format!("exec_rl_{purpose}_token"),
                            "expiresAtMs": chrono::Utc::now().timestamp_millis() + 300_000,
                        }),
                    )
                } else {
                    (404, serde_json::json!({}))
                };
                let payload = resp_json.to_string();
                let http = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                    payload.len()
                );
                let _ = sock.write_all(http.as_bytes()).await;
            });
        }
    });

    let store = Arc::new(Store::open_in_memory().unwrap());
    let session = SessionAuthority::new();
    let fallback = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api_before_adoption = format!("http://{}", fallback.local_addr().unwrap());
    let unexpected_fallback = tokio::spawn(async move { fallback.accept().await.is_ok() });
    let gateway = DaemonCloudGateway::with_client(
        session.clone(),
        CloudApiClient::new(&api_before_adoption).unwrap(),
    );
    let accounts = AccountAuthority::fixture(store.clone());
    let harness = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        dir.path().join("artifacts"),
        None,
        "development".into(),
    ));
    let ptys = exec_domain::pty::PtyManager::new();
    let _cleanup = OwnedPtyCleanup(ptys.clone());
    spawn_fixture_terminal(&ptys, dir.path(), "unrelated", "another-user");
    let runtime = tokio::runtime::Handle::current();
    let mgr = RunnerLeaseManager::attach(
        dir.path(),
        session.clone(),
        accounts.clone(),
        RunnerWorkloads {
            harness,
            ptys: ptys.clone(),
            sandbox: crate::sandbox::SandboxManager::for_tests(
                dir.path(),
                store.clone(),
                runtime.clone(),
            ),
            computer: crate::remote_tools::computer::ComputerManager::new(dir.path()),
            runtime,
        },
    )
    .expect("a running runner must be ready to adopt its first claim");
    assert!(session.principal().is_none());
    let api_url = format!("http://{addr}");
    let claimed = claim_enrollment(
        dir.path(),
        &api_url,
        "enr_1",
        Some("host_1"),
        "exec_rc_secret",
    )
    .await
    .unwrap();
    assert_eq!(claimed.user_id, "user_headless_1");
    assert_eq!(claimed.lease_token, "exec_rl_claim_token");

    mgr.tick_once(chrono::Utc::now().timestamp_millis())
        .await
        .unwrap();
    assert_eq!(session.principal().unwrap().user_id, "user_headless_1");

    let (sent, received) = tokio::sync::oneshot::channel();
    let request = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = runtime.block_on(gateway.send_bytes(Request::get(&["lease-fixture"])));
        let _ = sent.send(result);
    });
    let body = tokio::time::timeout(Duration::from_secs(2), received)
        .await
        .expect("the adopted runner must answer a live credential request without deadlocking")
        .unwrap()
        .expect("the lease must use its issuing API, even when the boot fallback differs");
    request.join().unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["origin"],
        "issuing-api"
    );
    assert!(
        !unexpected_fallback.is_finished(),
        "the boot fallback must not receive the runner bearer"
    );
    unexpected_fallback.abort();

    assert_eq!(
        accounts.current_account().unwrap().unwrap().user_id,
        "user_headless_1"
    );

    mgr.tick_once(claimed.lease_expires_at_ms - 10_000)
        .await
        .unwrap();
    let renewed = PersistedEnrollment::load(dir.path()).unwrap().unwrap();
    assert_eq!(renewed.lease_token, "exec_rl_renew_token");

    for status in [400, 401, 403, 404, 409, 503] {
        revoked.store(status, Ordering::SeqCst);
        assert_eq!(
            mgr.tick_once(renewed.lease_expires_at_ms - 5_000).await,
            Err(RenewError::Transient),
            "status {status} without an explicit revoke signal must be retryable",
        );
        assert_eq!(session.principal().unwrap().user_id, "user_headless_1");
        assert!(
            !PersistedEnrollment::load(dir.path())
                .unwrap()
                .unwrap()
                .revoked
        );
    }

    spawn_fixture_terminal(&ptys, dir.path(), "lease-owned", "user_headless_1");
    assert!(ptys.is_live("lease-owned") && ptys.is_live("unrelated"));

    revoked.store(401, Ordering::SeqCst);
    assert_eq!(
        mgr.tick_once(renewed.lease_expires_at_ms).await,
        Err(RenewError::Transient),
    );
    assert!(session.principal().is_none());
    tokio::time::timeout(Duration::from_secs(2), async {
        while ptys.is_live("lease-owned") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("expiration must stop the expired account's PTY");
    assert!(
        ptys.is_live("unrelated"),
        "expiry must preserve the other account's PTY"
    );
    assert!(
        !PersistedEnrollment::load(dir.path())
            .unwrap()
            .unwrap()
            .revoked
    );

    revoked.store(1, Ordering::SeqCst);
    assert_eq!(
        mgr.tick_once(renewed.lease_expires_at_ms - 5_000).await,
        Err(RenewError::Revoked)
    );
    assert!(session.principal().is_none());
    assert!(accounts.current_account().unwrap().is_none());
    assert!(
        PersistedEnrollment::load(dir.path())
            .unwrap()
            .unwrap()
            .revoked
    );
}
