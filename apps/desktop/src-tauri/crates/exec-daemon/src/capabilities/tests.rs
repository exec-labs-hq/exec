use crate::wire::{WireCredential, WireShellEffect};
use exec_domain::VerifiedPrincipal;
use std::time::Duration;

use std::sync::mpsc;

use super::session::{now_ms, MIN_CREDENTIAL_VALIDITY_MS};
use super::*;

#[test]
fn isolated_qa_secrets_never_consult_a_credential_store() {
    let secrets = QaHarnessSecrets;
    assert_eq!(secrets.harness_api_key("user", "harness"), Ok(None));
    let error = secrets
        .set_harness_api_key("user", "harness", Some("test-key"))
        .expect_err("QA must refuse credential persistence");
    assert_eq!(error.code, "qa_credentials_unavailable");
}

struct Controls {
    sent: mpsc::SyncSender<(String, u64, i64)>,
}

impl SessionControl for Controls {
    fn request_credential(
        &self,
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    ) -> bool {
        self.sent
            .try_send((request_id, session_epoch, min_validity_ms))
            .is_ok()
    }

    fn request_shell_effect(
        &self,
        _request_id: String,
        _session_epoch: u64,
        _effect: WireShellEffect,
    ) -> bool {
        false
    }
}

fn principal() -> VerifiedPrincipal {
    VerifiedPrincipal {
        user_id: "user-1".to_owned(),
        organization_id: None,
        organization_role: None,
    }
}

#[test]
fn credential_reply_is_correlated_to_the_active_connection_and_epoch() {
    let authority = SessionAuthority::new();
    let (sent_tx, sent_rx) = mpsc::sync_channel(1);
    authority.bind(
        "connection-1".to_owned(),
        Some(principal()),
        7,
        Arc::new(Controls { sent: sent_tx }),
    );

    let waiting = {
        let authority = authority.clone();
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new()
                .expect("runtime")
                .block_on(authority.credential())
        })
    };
    let (request_id, epoch, minimum) = sent_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("credential request");
    assert_eq!(epoch, 7);
    assert_eq!(minimum, MIN_CREDENTIAL_VALIDITY_MS);

    // A reply from a prior connection cannot satisfy the waiter.
    authority.accept_credential(
        "connection-old",
        request_id.clone(),
        epoch,
        Some(WireCredential {
            bearer: "wrong".to_owned(),
            expires_at_ms: now_ms() + 60_000,
        }),
    );
    authority.accept_credential(
        "connection-1",
        request_id,
        epoch,
        Some(WireCredential {
            bearer: "ephemeral".to_owned(),
            expires_at_ms: now_ms() + 60_000,
        }),
    );
    assert!(waiting.join().expect("join").is_ok());
}

#[test]
fn session_change_cancels_a_pending_credential_wait() {
    let authority = SessionAuthority::new();
    let (sent_tx, sent_rx) = mpsc::sync_channel(1);
    authority.bind(
        "connection-1".to_owned(),
        Some(principal()),
        1,
        Arc::new(Controls { sent: sent_tx }),
    );
    let waiting = {
        let authority = authority.clone();
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new()
                .expect("runtime")
                .block_on(authority.credential())
        })
    };
    let _ = sent_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("request");
    authority.update("connection-1", 2, None);
    match waiting.join().expect("join") {
        Ok(_) => panic!("session change must cancel the waiter"),
        Err(error) => assert_eq!(error.code, "cloud_unavailable"),
    }
}

#[test]
fn refreshing_the_same_session_preserves_its_pending_credential_request() {
    let authority = SessionAuthority::new();
    let (sent_tx, sent_rx) = mpsc::sync_channel(1);
    authority.bind(
        "connection-1".to_owned(),
        Some(principal()),
        7,
        Arc::new(Controls { sent: sent_tx }),
    );
    let waiting = {
        let authority = authority.clone();
        std::thread::spawn(move || {
            tokio::runtime::Runtime::new()
                .expect("runtime")
                .block_on(authority.credential())
        })
    };
    let (request_id, epoch, _) = sent_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("credential request");

    authority.update("connection-1", epoch, Some(principal()));
    authority.accept_credential(
        "connection-1",
        request_id,
        epoch,
        Some(WireCredential {
            bearer: "refreshed".to_owned(),
            expires_at_ms: now_ms() + 60_000,
        }),
    );

    assert!(
        waiting.join().expect("join").is_ok(),
        "publishing an unchanged identity must preserve the refresh waiter"
    );
}

#[test]
fn account_workspace_role_and_new_epoch_changes_cancel_refresh_waits() {
    let mut account = principal();
    account.user_id = "user-2".into();
    let mut workspace = principal();
    workspace.organization_id = Some("org-2".into());
    let mut role = principal();
    role.organization_role = Some("org:admin".into());
    for replacement in [account, workspace, role, principal()] {
        let authority = SessionAuthority::new();
        let (sent_tx, sent_rx) = mpsc::sync_channel(1);
        authority.bind(
            "connection-1".to_owned(),
            Some(principal()),
            7,
            Arc::new(Controls { sent: sent_tx }),
        );
        let waiting = {
            let authority = authority.clone();
            std::thread::spawn(move || {
                tokio::runtime::Runtime::new()
                    .expect("runtime")
                    .block_on(authority.credential())
            })
        };
        sent_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("credential request");
        let epoch = if replacement == principal() { 8 } else { 7 };
        authority.update("connection-1", epoch, Some(replacement));
        assert!(waiting.join().expect("join").is_err());
    }
}

#[test]
fn saved_tools_keychain_calls_are_bounded_and_never_stack_blocked_threads() {
    static BUSY: AtomicBool = AtomicBool::new(false);
    let started = std::time::Instant::now();
    let stuck = bounded(&BUSY, Duration::from_millis(50), || {
        std::thread::sleep(Duration::from_millis(400));
        Ok(())
    });
    assert_eq!(stuck.unwrap_err().code, "mcp_settings_unavailable");
    // The first call still owns its thread, so this one is refused without waiting.
    let refused = bounded(&BUSY, Duration::from_secs(5), || Ok(()));
    assert_eq!(refused.unwrap_err().code, "mcp_settings_unavailable");
    assert!(started.elapsed() < Duration::from_millis(300));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(bounded(&BUSY, Duration::from_secs(5), || Ok(7)).unwrap(), 7);
}

#[test]
fn a_silent_read_declines_instead_of_waiting_behind_a_call_that_may_prompt() {
    let (entered, wait_entered) = mpsc::channel();
    let (release, wait_release) = mpsc::channel::<()>();
    let prompting_call = std::thread::spawn(move || {
        prompting(|| {
            entered.send(()).unwrap();
            let _ = wait_release.recv();
        });
    });
    wait_entered.recv().unwrap();
    let started = std::time::Instant::now();
    // The no-prompt switch is process-wide, so this read must never overlap that call. It
    // returns before reaching the Keychain, so nothing real is touched.
    let declined = read_without_prompt("com.exec.unused-service", "unused-account");
    assert_eq!(declined.unwrap_err().code, "mcp_settings_unavailable");
    assert!(started.elapsed() < Duration::from_secs(1));
    release.send(()).unwrap();
    prompting_call.join().unwrap();
}

#[test]
fn disconnecting_secondary_local_connection_preserves_primary_shell_session() {
    let authority = SessionAuthority::new();
    let (tx_a, _rx_a) = mpsc::sync_channel(4);
    let (tx_b, _rx_b) = mpsc::sync_channel(4);
    let user = principal();
    authority.bind(
        "desktop-shell".into(),
        Some(user.clone()),
        1,
        Arc::new(Controls { sent: tx_a }),
    );
    authority.bind(
        "secondary-local-client".into(),
        Some(user.clone()),
        1,
        Arc::new(Controls { sent: tx_b }),
    );
    assert_eq!(authority.principal_for("desktop-shell"), Some(user.clone()));
    assert_eq!(
        authority.principal_for("secondary-local-client"),
        Some(user.clone())
    );

    authority.unbind("secondary-local-client");
    assert_eq!(authority.principal_for("secondary-local-client"), None);
    assert_eq!(
        authority.principal_for("desktop-shell"),
        Some(user.clone()),
        "disconnecting a secondary local socket must never sign out the still-open desktop shell"
    );
    assert_eq!(authority.principal(), Some(user));
}
