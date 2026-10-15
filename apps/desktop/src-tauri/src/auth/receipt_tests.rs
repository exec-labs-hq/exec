use super::session_sync::{sync_session_with, SessionAuthBridge};
use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde_json::json;
use std::cell::{Cell, RefCell};

#[derive(Default)]
struct Bridge {
    forwards: Cell<usize>,
}
impl SessionAuthBridge for Bridge {
    fn update_auth(&self, _: String, _: i64, _: u64) {
        self.forwards.set(self.forwards.get() + 1);
    }
}

fn payload(epoch: u64, user: &str, organization: &str, role: &str) -> ClerkSessionSync {
    let claims = json!({ "org_id": organization, "org_role": role });
    ClerkSessionSync {
        auth_epoch: epoch,
        token: format!(
            "header.{}.signature",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap())
        ),
        expires_at: Utc::now().timestamp() + 600,
        user: PublicUser {
            id: user.into(),
            email: String::new(),
            email_verified: false,
            display_name: String::new(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        },
    }
}

#[test]
fn accepted_initial_commit_returns_only_the_exact_locked_epoch_and_signin_flag() {
    let service = AuthService::new();
    let before = service.transition_epoch();
    let bridge = Bridge::default();
    let order = RefCell::new(Vec::new());
    let receipt = sync_session_with(
        &service,
        &bridge,
        payload(before, "user_receipt", "org_one", "org:admin"),
        |_| {
            assert!(service.transition_lock.try_lock().is_err());
            assert_eq!(service.current_user_id(), None);
            assert_eq!(bridge.forwards.get(), 0);
            order.borrow_mut().push("publish");
            Ok(())
        },
        |outcome| {
            assert!(service.transition_lock.try_lock().is_err());
            assert_eq!(service.transition_epoch(), before + 1);
            assert!(outcome.became_signed_in);
            assert_eq!(service.current_user_id().as_deref(), Some("user_receipt"));
            assert_eq!(bridge.forwards.get(), 1);
            order.borrow_mut().push("emit");
        },
    )
    .unwrap();
    assert_eq!(*order.borrow(), ["publish", "emit"]);
    assert_eq!(
        serde_json::to_value(receipt).unwrap(),
        json!({ "authEpoch": before + 1, "becameSignedIn": true })
    );
}

#[test]
fn refresh_and_workspace_role_user_transitions_report_noninitial_commits_truthfully() {
    let service = AuthService::new();
    let bridge = Bridge::default();
    sync_session_with(
        &service,
        &bridge,
        payload(
            service.transition_epoch(),
            "user_one",
            "org_one",
            "org:admin",
        ),
        |_| Ok(()),
        |_| {},
    )
    .unwrap();
    for (user, organization, role, changed) in [
        ("user_one", "org_one", "org:admin", false),
        ("user_one", "org_two", "org:admin", true),
        ("user_one", "org_two", "org:member", true),
        ("user_two", "org_two", "org:member", true),
    ] {
        let before = service.transition_epoch();
        let receipt = sync_session_with(
            &service,
            &bridge,
            payload(before, user, organization, role),
            |_| Ok(()),
            |outcome| assert!(!outcome.became_signed_in),
        )
        .unwrap();
        assert_eq!(service.transition_epoch(), before + u64::from(changed));
        assert_eq!(
            serde_json::to_value(receipt).unwrap(),
            json!({ "authEpoch": before + u64::from(changed), "becameSignedIn": false })
        );
    }
}

#[test]
fn stale_and_pending_logout_requests_never_publish_forward_or_emit() {
    for pending in [false, true] {
        let service = AuthService::new();
        let before = service.transition_epoch();
        if pending {
            service.logout_pending.store(true, Ordering::Release);
        } else {
            service.clear().unwrap();
        }
        let bridge = Bridge::default();
        let result = sync_session_with(
            &service,
            &bridge,
            payload(before, "user_stale", "org_one", "org:admin"),
            |_| panic!("unaccepted authority must not publish"),
            |_| panic!("unaccepted authority must not emit"),
        );
        let expected = if pending {
            "auth_logout_pending"
        } else {
            "auth_stale"
        };
        assert_eq!(result, Err(expected.into()));
        assert_eq!(service.current_user_id(), None);
        assert_eq!(bridge.forwards.get(), 0);
    }
}

#[test]
fn failed_publication_has_no_receipt_or_effects_and_exact_retry_is_initial() {
    let service = AuthService::new();
    let before = service.transition_epoch();
    let bridge = Bridge::default();
    assert_eq!(
        sync_session_with(
            &service,
            &bridge,
            payload(before, "user_retry", "org_one", "org:admin"),
            |_| Err("auth_storage_save".into()),
            |_| panic!("failed publication must not emit"),
        ),
        Err("auth_storage_save".into())
    );
    assert_eq!(service.transition_epoch(), before);
    assert_eq!(service.current_user_id(), None);
    assert_eq!(bridge.forwards.get(), 0);
    let receipt = sync_session_with(
        &service,
        &bridge,
        payload(before, "user_retry", "org_one", "org:admin"),
        |_| Ok(()),
        |_| {},
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(receipt).unwrap(),
        json!({ "authEpoch": before + 1, "becameSignedIn": true })
    );
}

#[test]
fn a_later_logout_cannot_change_a_receipt_or_make_its_epoch_current_again() {
    let service = AuthService::new();
    let before = service.transition_epoch();
    let bridge = Bridge::default();
    let receipt = sync_session_with(
        &service,
        &bridge,
        payload(before, "user_receipt", "org_one", "org:admin"),
        |_| Ok(()),
        |_| {},
    )
    .unwrap();
    let accepted = service.transition_epoch();
    service.clear().unwrap();
    assert_eq!(service.transition_epoch(), accepted + 1);
    assert_eq!(
        sync_session_with(
            &service,
            &bridge,
            payload(accepted, "user_receipt", "org_one", "org:admin"),
            |_| panic!("receipt must not revive logged-out authority"),
            |_| panic!("receipt must not revive a logged-out event"),
        ),
        Err("auth_stale".into())
    );
    assert_eq!(bridge.forwards.get(), 1);
    assert_eq!(service.current_user_id(), None);
    assert_eq!(
        serde_json::to_value(receipt).unwrap(),
        json!({ "authEpoch": before + 1, "becameSignedIn": true })
    );
}
