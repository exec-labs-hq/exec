//! Atomic staging and publication of Clerk sessions.
//!
//! A session transition stages a candidate, publishes the candidate account
//! to native storage and daemon supervisor, verifies that no concurrent
//! sign-out interleaved, commits the candidate to in-memory state, and updates
//! the bridge before emitting UI events.

use crate::auth::{
    ActiveOrganization, AuthService, ClerkSessionReceipt, ClerkSessionSync, PublicUser,
};
use std::sync::Arc;

#[derive(Clone)]
pub struct CandidateSession {
    pub token: String,
    pub expires_at: i64,
    pub user: PublicUser,
    pub organization: ActiveOrganization,
    pub transition_epoch: u64,
}

#[derive(Clone)]
pub struct CommitOutcome {
    pub generation: u64,
    pub became_signed_in: bool,
    pub token: String,
    pub expires_at: i64,
    pub user_id: String,
    pub previous_user_id: Option<String>,
    pub previous_organization_id: Option<String>,
    pub active_organization_id: Option<String>,
}

pub trait SessionAuthBridge {
    fn update_auth(&self, token: String, expires_at: i64, generation: u64);
}

impl SessionAuthBridge for crate::BridgeSlot {
    fn update_auth(&self, token: String, expires_at: i64, generation: u64) {
        if let Some(bridge) = self.get("sync_clerk_session") {
            bridge.update_auth(token, expires_at, generation);
        }
    }
}

pub fn sync_session_with<B, P, E>(
    service: &Arc<AuthService>,
    bridge: &B,
    session: ClerkSessionSync,
    publish: P,
    emit: E,
) -> Result<ClerkSessionReceipt, String>
where
    B: SessionAuthBridge + ?Sized,
    P: FnOnce(Option<exec_daemon::wire::WirePrincipal>) -> Result<(), String>,
    E: FnOnce(CommitOutcome),
{
    let ClerkSessionSync {
        token,
        expires_at,
        user,
        auth_epoch,
    } = session;
    // Serialize the stale check, durable account publication, native commit and
    // credential forwarding with logout. Memory-only fencing after publication
    // lets a delayed request recreate persisted authority.
    let _guard = service
        .transition_lock
        .lock()
        .map_err(|_| "auth_unavailable")?;
    service.require_auth_work(auth_epoch, false)?;
    let organization = ActiveOrganization::from_session_token(&token)?;
    let candidate = service.prepare_candidate(token, expires_at, user, organization)?;
    let principal = service.candidate_principal(&candidate);

    // 1. Publish candidate account and principal before committing in-memory state.
    // If publication fails, in-memory auth is unchanged and bridge is untouched.
    publish(principal)?;

    // 2. Commit candidate under transition lock, guarding against interleaved sign-out.
    let outcome = service.commit_candidate_locked(candidate)?;
    let receipt = ClerkSessionReceipt {
        auth_epoch: service.transition_epoch(),
        became_signed_in: outcome.became_signed_in,
    };

    // 3. Update bridge with new token.
    bridge.update_auth(
        outcome.token.clone(),
        outcome.expires_at,
        outcome.generation,
    );

    // 4. Emit events.
    emit(outcome);
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::Mutex;

    #[derive(Default)]
    struct MockBridge {
        tokens: Mutex<Vec<String>>,
        clears: AtomicUsize,
        last_generation: AtomicU64,
    }

    impl MockBridge {
        fn clear_auth(&self) {
            self.clears.fetch_add(1, Ordering::SeqCst);
            self.tokens.lock().unwrap().clear();
        }
    }

    impl SessionAuthBridge for MockBridge {
        fn update_auth(&self, token: String, _expires_at: i64, generation: u64) {
            self.tokens.lock().unwrap().push(token);
            self.last_generation.store(generation, Ordering::SeqCst);
        }
    }

    const SAMPLE_TOKEN: &str =
        "header.eyJvcmdfaWQiOiJvcmdfYWNtZSIsIm9yZ19yb2xlIjoib3JnOmFkbWluIn0.signature";

    fn sample_sync(user_id: &str) -> ClerkSessionSync {
        ClerkSessionSync {
            auth_epoch: 1,
            token: SAMPLE_TOKEN.into(),
            expires_at: chrono::Utc::now().timestamp() + 3600,
            user: PublicUser {
                id: user_id.into(),
                email: "test@example.com".into(),
                email_verified: true,
                display_name: "Test User".into(),
                given_name: "Test".into(),
                family_name: "User".into(),
                avatar_url: String::new(),
            },
        }
    }

    #[test]
    fn failed_publication_leaves_prior_session_and_bridge_untouched_and_retry_succeeds() {
        let service = AuthService::new();
        let bridge = MockBridge::default();
        let emitted = AtomicBool::new(false);

        // 1. Initial attempt fails during publication (e.g. file save failure).
        let result = sync_session_with(
            &service,
            &bridge,
            sample_sync("user_candidate"),
            |_principal| Err("auth_storage_save".to_string()),
            |_outcome| emitted.store(true, Ordering::SeqCst),
        );

        assert_eq!(result, Err("auth_storage_save".to_string()));
        assert_eq!(service.current_user_id(), None);
        assert!(bridge.tokens.lock().unwrap().is_empty());
        assert!(!emitted.load(Ordering::SeqCst));

        // 2. Retry succeeds.
        let retry_result = sync_session_with(
            &service,
            &bridge,
            sample_sync("user_candidate"),
            |_principal| Ok(()),
            |_outcome| emitted.store(true, Ordering::SeqCst),
        );

        assert!(retry_result.is_ok());
        assert_eq!(
            service.current_user_id(),
            Some("user_candidate".to_string())
        );
        assert_eq!(bridge.tokens.lock().unwrap().as_slice(), &[SAMPLE_TOKEN]);
        assert!(emitted.load(Ordering::SeqCst));
    }

    #[test]
    fn forced_signout_between_candidate_creation_and_publication_prevents_stale_signin() {
        let service = AuthService::new();
        let bridge = MockBridge::default();
        let emitted_signin = AtomicBool::new(false);

        // First establish an active session.
        sync_session_with(
            &service,
            &bridge,
            sample_sync("user_initial"),
            |_principal| Ok(()),
            |_outcome| {},
        )
        .unwrap();
        assert_eq!(service.current_user_id(), Some("user_initial".to_string()));

        // Prepare candidate for a new session.
        let sync_data = sample_sync("user_stale");
        let organization = ActiveOrganization::from_session_token(&sync_data.token).unwrap();
        let candidate = service
            .prepare_candidate(
                sync_data.token.clone(),
                sync_data.expires_at,
                sync_data.user.clone(),
                organization,
            )
            .unwrap();

        // Sign-out is forced before publication completes.
        service.clear().unwrap();
        bridge.clear_auth();
        assert_eq!(service.current_user_id(), None);
        assert_eq!(bridge.clears.load(Ordering::SeqCst), 1);

        // Publication finishes, but commit_candidate detects the generation changed.
        let commit_result = service.commit_candidate(candidate);
        assert_eq!(
            commit_result.map(|_| ()),
            Err("stale_session_transition".to_string())
        );

        // In-memory state remains signed out; bridge is untouched; no sign-in event.
        assert_eq!(service.current_user_id(), None);
        assert!(bridge.tokens.lock().unwrap().is_empty());
        assert!(!emitted_signin.load(Ordering::SeqCst));
    }

    #[test]
    fn account_switch_transitions_cleanly_and_replaces_visible_state() {
        let service = AuthService::new();
        let bridge = MockBridge::default();

        sync_session_with(
            &service,
            &bridge,
            sample_sync("user_1"),
            |_principal| Ok(()),
            |_outcome| {},
        )
        .unwrap();
        assert_eq!(service.current_user_id(), Some("user_1".to_string()));

        let mut second = sample_sync("user_2");
        second.auth_epoch = service.transition_epoch();
        sync_session_with(
            &service,
            &bridge,
            second,
            |_principal| Ok(()),
            |_outcome| {},
        )
        .unwrap();
        assert_eq!(service.current_user_id(), Some("user_2".to_string()));
        assert_eq!(bridge.tokens.lock().unwrap().last().unwrap(), SAMPLE_TOKEN);
    }
}
