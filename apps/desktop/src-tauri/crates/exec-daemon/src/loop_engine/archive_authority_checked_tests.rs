//! Unavailable archive authority reaches lane health without changing work.
use super::super::test_support::{world, NOW};
use super::tests::achieved_world;
use super::{reconcile_achieved_archives, ArchiveEffects, ArchiveOperation, ArchiveStartError};
use crate::lifecycle::{HealthFailure, HealthLane, HealthReporter};
use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_domain::event_sink::EventSink;
use exec_domain::store::loops::achieved_archive::AchievedArchive;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct Authority {
    first: Result<Option<AccountLease>, AccountError>,
    later_error: bool,
    reads: AtomicUsize,
}
impl AuthSessionPort for Authority {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        if self.reads.fetch_add(1, Ordering::SeqCst) > 0 && self.later_error {
            Err(AccountError::Unavailable)
        } else {
            self.first.clone()
        }
    }
}
impl ArchiveEffects for Authority {
    fn start(&self, _: &AchievedArchive, _: &AccountLease) -> Result<String, ArchiveStartError> {
        panic!("unavailable authority must not start archive")
    }
    fn status(&self, _: &str, _: &str) -> Result<ArchiveOperation, &'static str> {
        Ok(ArchiveOperation::Pending)
    }
    fn cancel(&self, _: &str, _: &str, _: &AccountLease) {
        panic!("unavailable authority must not cancel archive")
    }
}

#[test]
fn an_unavailable_archive_account_is_unhealthy_and_signed_out_is_idle() {
    let world = world();
    let reporter = HealthReporter::new(
        world.store.clone(),
        world.events.clone() as Arc<dyn EventSink>,
        world.effects.clone(),
    );
    let authority = Authority {
        first: Err(AccountError::Unavailable),
        later_error: false,
        reads: AtomicUsize::new(0),
    };
    for now in 1..=3 {
        let result = reconcile_achieved_archives(&world.store, &authority, NOW);
        assert!(
            result.is_err(),
            "unavailable account is not a successful archive pass"
        );
        let health = reporter.record(
            HealthLane::Archive,
            result.map(|_| ()).map_err(|_| HealthFailure::Read),
            now,
        );
        assert_eq!(health.healthy, now < 3);
    }
    let signed_out = Authority {
        first: Ok(None),
        later_error: false,
        reads: AtomicUsize::new(0),
    };
    assert!(reconcile_achieved_archives(&world.store, &signed_out, NOW)
        .unwrap()
        .is_empty());
    assert!(reporter.record(HealthLane::Archive, Ok(()), 4).healthy);
}

#[test]
fn authority_failure_after_candidate_read_does_not_claim_or_start_archive() {
    let world = achieved_world(true);
    let before = world
        .store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0)
        .ledger;
    let authority = Authority {
        first: Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        })),
        later_error: true,
        reads: AtomicUsize::new(0),
    };
    assert!(reconcile_achieved_archives(&world.store, &authority, NOW + 1).is_err());
    let after = world
        .store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0)
        .ledger;
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap(),
        "authority uncertainty cannot consume an archive attempt"
    );
}

struct PostClaimTransient {
    reads: AtomicUsize,
    starts: AtomicUsize,
    start_calls: AtomicUsize,
    fail_on_read: Option<usize>,
    fail_first_start: bool,
}
impl AuthSessionPort for PostClaimTransient {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        if self.fail_on_read == Some(self.reads.fetch_add(1, Ordering::SeqCst)) {
            return Err(AccountError::Unavailable);
        }
        Ok(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 1,
        }))
    }
}
impl ArchiveEffects for PostClaimTransient {
    fn start(&self, _: &AchievedArchive, _: &AccountLease) -> Result<String, ArchiveStartError> {
        if self.fail_first_start && self.start_calls.fetch_add(1, Ordering::SeqCst) == 0 {
            return Err(ArchiveStartError::Authority);
        }
        self.starts.fetch_add(1, Ordering::SeqCst);
        Ok("operation-1".into())
    }
    fn status(&self, _: &str, _: &str) -> Result<ArchiveOperation, &'static str> {
        Ok(ArchiveOperation::Pending)
    }
    fn cancel(&self, _: &str, _: &str, _: &AccountLease) {}
}

#[test]
fn transient_post_claim_authority_failure_preserves_archive_attempt() {
    let world = achieved_world(true);
    let before = world
        .store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0)
        .ledger;
    let effects = PostClaimTransient {
        reads: AtomicUsize::new(0),
        starts: AtomicUsize::new(0),
        start_calls: AtomicUsize::new(0),
        fail_on_read: Some(2),
        fail_first_start: false,
    };
    assert!(reconcile_achieved_archives(&world.store, &effects, NOW + 1).is_err());
    assert_eq!(effects.starts.load(Ordering::SeqCst), 0);
    let after = world
        .store
        .achieved_archive_candidates("user-1", NOW + 10_002, 20)
        .unwrap()
        .remove(0)
        .ledger;
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap()
    );
    reconcile_achieved_archives(&world.store, &effects, NOW + 2).unwrap();
    assert_eq!(effects.starts.load(Ordering::SeqCst), 1);
}

#[test]
fn transient_archive_start_authority_failure_preserves_archive_attempt() {
    let world = achieved_world(true);
    let before = world
        .store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0)
        .ledger;
    let effects = PostClaimTransient {
        reads: AtomicUsize::new(0),
        starts: AtomicUsize::new(0),
        start_calls: AtomicUsize::new(0),
        fail_on_read: None,
        fail_first_start: true,
    };
    assert!(reconcile_achieved_archives(&world.store, &effects, NOW + 1).is_err());
    assert_eq!(effects.starts.load(Ordering::SeqCst), 0);
    let after = world
        .store
        .achieved_archive_candidates("user-1", NOW + 10_002, 20)
        .unwrap()
        .remove(0)
        .ledger;
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(after).unwrap()
    );
    reconcile_achieved_archives(&world.store, &effects, NOW + 2).unwrap();
    assert_eq!(effects.starts.load(Ordering::SeqCst), 1);
}
