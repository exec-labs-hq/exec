use super::super::super::HarnessHostRuntime;
use super::super::connection_check::cleanup::ScopedPingSessionGuard;
use super::*;
use std::sync::Arc;

#[tokio::test]
async fn dropped_ping_retries_failed_close_before_releasing_ownership() {
    use super::super::super::{RuntimeState, ScopedSessionKind, ScopedSessionOwnership};
    use crate::harness_host::protocol::{
        AcknowledgedResult, HarnessFailure, HarnessFailureCode, HarnessResponse,
    };
    use crate::store::Store;
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    runtime.scoped_sessions.lock().unwrap().insert(
        "ping-1".into(),
        ScopedSessionOwnership {
            user_id: "user-1".into(),
            owner_id: "owner-1".into(),
            harness_id: "codex".into(),
            kind: ScopedSessionKind::MemoryLesson,
            pending_decisions: std::collections::HashMap::new(),
            canvas: None,
        },
    );
    let ack = || {
        Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some("ping-1".into()),
        }))
    };
    let (bridge, _, _) = crate::harness_host::bridge::scripted_recording_bridge(vec![
        ack(),
        Err(HarnessFailure {
            code: HarnessFailureCode::InvalidRequest,
            message: "temporary close failure".into(),
            retryable: true,
        }),
        ack(),
    ]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let scratch = super::super::connection_check::cleanup::ScratchDirGuard::create().unwrap();
    let cwd = scratch.0.clone();
    drop(ScopedPingSessionGuard {
        runtime: runtime.clone(),
        user_id: "user-1".into(),
        session_id: "ping-1".into(),
        armed: true,
        scratch: Some(scratch),
    });
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while runtime.has_active_scoped_sessions() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("failed close must be retried by its cleanup owner");
    assert!(
        !cwd.exists(),
        "a confirmed close must release its scratch directory"
    );
}

#[test]
fn stopping_cleanup_runtime_preserves_unconfirmed_ping_cwd() {
    use super::super::connection_check::cleanup::ScratchDirGuard;
    use crate::store::Store;
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let executor = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let scratch = ScratchDirGuard::create().unwrap();
    let cwd = scratch.0.clone();
    let entered = executor.enter();
    drop(ScopedPingSessionGuard {
        runtime,
        user_id: "user-1".into(),
        session_id: "ping-1".into(),
        armed: true,
        scratch: Some(scratch),
    });
    drop(entered);
    drop(executor);
    assert!(
        cwd.exists(),
        "cancelling a cleanup task cannot prove native closure"
    );
    std::fs::remove_dir_all(cwd).unwrap();
}

#[tokio::test]
async fn scratch_directory_stays_owned_until_acknowledged_close() {
    use super::super::super::RuntimeState;
    use super::super::connection_check::cleanup::ScratchDirGuard;
    use crate::store::Store;
    let root = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        Arc::new(Store::open_in_memory().unwrap()),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Starting;
    let scratch = ScratchDirGuard::create().unwrap();
    let cwd = scratch.0.clone();
    let mut guard = ScopedPingSessionGuard {
        runtime: runtime.clone(),
        user_id: "user-1".into(),
        session_id: "ping-1".into(),
        armed: true,
        scratch: Some(scratch),
    };
    guard.close().await;
    assert!(
        guard.armed && cwd.exists(),
        "unproven close must retain the live child's cwd"
    );
    *runtime.state.lock().unwrap() = RuntimeState::Vacant;
    guard.close().await;
    assert!(!guard.armed && !cwd.exists());
}

#[test]
fn explicit_auth_wins_over_subscription_guidance_and_statuses_are_tokens() {
    for message in [
        "OAuth session expired. Sign in again to use your subscription.",
        "invalid_api_key: subscription authentication failed",
        "401: not logged in; subscription available after login",
    ] {
        assert_eq!(
            classify_human_connection_failure("codex", "Codex", "needs_sign_in", message, false, 1)
                .status,
            "sign_in_required"
        );
    }
    assert_eq!(
        classify_human_connection_failure(
            "codex",
            "Codex",
            "subscription_required",
            "OAuth session expired. Sign in again to use your subscription.",
            false,
            1
        )
        .status,
        "sign_in_required"
    );
    for message in ["request id 14029", "version 14299", "trace id 14019"] {
        assert_eq!(
            classify_human_connection_failure("codex", "Codex", "unavailable", message, false, 1)
                .status,
            "unavailable"
        );
    }
    for message in [
        "402 Payment required",
        "403: Your subscription does not have access",
        "credit balance too low",
        "insufficient quota",
        "upgrade your plan",
        "card declined",
    ] {
        assert_eq!(
            classify_human_connection_failure(
                "codex",
                "Codex",
                "-32000 NeedsSignIn",
                message,
                false,
                1
            )
            .status,
            "billing_required"
        );
    }
}

#[test]
fn translates_billing_auth_quota_and_json_errors_into_plain_human_copy() {
    let billing = classify_human_connection_failure(
        "kimi_code",
        "Kimi Code",
        "NeedsSignIn",
        r#"{"error":{"code":402,"message":"Your current subscription does not have access to Kimi Code right now."}}"#,
        false,
        310,
    );
    assert_eq!(billing.status, "billing_required");
    assert!(!billing.ok);
    assert_eq!(billing.headline, "Billing or plan needs attention");
    assert!(!billing.message.contains('{') && !billing.message.contains("402"));
    assert!(billing.message.contains("payment method") || billing.message.contains("subscription"));

    let auth = classify_human_connection_failure(
        "claude_code",
        "Claude Code",
        "NeedsSignIn",
        "Failed to authenticate: OAuth session expired and could not be refreshed.",
        true,
        190,
    );
    assert_eq!(auth.status, "sign_in_required");
    assert_eq!(auth.suggested_action, Some("sign_in"));
    assert!(auth.message.contains("API key"));

    let quota = classify_human_connection_failure(
        "codex",
        "Codex",
        "CapacityExhausted",
        "429 Too Many Requests",
        false,
        400,
    );
    assert_eq!(quota.status, "quota_exceeded");
    assert!(!quota.message.contains("429"));
}
