//! Local revocation of queued native callbacks. Only live tool workers hold strong permits.
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering},
        Arc, Mutex, Weak,
    },
};

#[derive(Clone)]
pub(crate) struct Permit {
    active: Arc<AtomicBool>,
    expiry: Arc<AtomicI64>,
    account: Option<(Arc<crate::auth::AuthService>, u64)>,
}
impl Permit {
    pub(crate) fn expire_at(&self, expiry: i64) {
        self.expiry.fetch_min(expiry, Ordering::AcqRel);
    }
    pub(crate) fn with_account(mut self, account: Option<Arc<crate::auth::AuthService>>) -> Self {
        if self.account.is_none() {
            self.account = account.map(|account| {
                let epoch = account.transition_epoch();
                (account, epoch)
            });
        }
        self
    }
    pub(crate) fn live(&self) -> bool {
        self.active.load(Ordering::Acquire)
            && chrono::Utc::now().timestamp_millis() < self.expiry.load(Ordering::Acquire)
            && self
                .account
                .as_ref()
                .is_none_or(|(account, epoch)| account.transition_epoch() == *epoch)
    }
}
pub(crate) struct Lease(Permit);
impl Lease {
    pub(crate) fn permit(&self) -> Permit {
        self.0.clone()
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.active.store(false, Ordering::Release);
    }
}
#[derive(Default)]
pub(crate) struct Permits(Mutex<State>);
#[derive(Default)]
struct State {
    closed: bool,
    sessions: HashMap<String, Vec<Weak<AtomicBool>>>,
}
impl Permits {
    pub(crate) fn begin(&self, session: &str) -> Option<Lease> {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.closed {
            return None;
        }
        state.sessions.retain(|_, permits| {
            permits.retain(|permit| permit.strong_count() > 0);
            !permits.is_empty()
        });
        let permit = Permit {
            active: Arc::new(AtomicBool::new(true)),
            expiry: Arc::new(AtomicI64::new(i64::MAX)),
            account: None,
        };
        state
            .sessions
            .entry(session.into())
            .or_default()
            .push(Arc::downgrade(&permit.active));
        Some(Lease(permit))
    }
    pub(crate) fn end(&self, session: &str) {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(permits) = state.sessions.remove(session) {
            invalidate(permits);
        }
    }
    pub(crate) fn close(&self) {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.closed = true;
        for (_, permits) in state.sessions.drain() {
            invalidate(permits);
        }
    }
}
fn invalidate(permits: Vec<Weak<AtomicBool>>) {
    for permit in permits.into_iter().filter_map(|permit| permit.upgrade()) {
        permit.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    #[test]
    fn a_queued_callback_does_not_execute_after_session_revocation() {
        let permits = Permits::default();
        let lease = permits.begin("session").unwrap();
        let permit = lease.permit();
        let effects = Cell::new(0);
        let queued = || {
            if super::super::queued_check(&Some(permit.clone())).is_ok() {
                effects.set(effects.get() + 1);
            }
        };
        permits.end("session");
        queued();
        assert_eq!(effects.get(), 0);
    }
    #[test]
    fn connection_close_fences_every_worker_and_future_admission() {
        let permits = Permits::default();
        let a = permits.begin("a").unwrap();
        let b = permits.begin("b").unwrap();
        permits.close();
        assert!(!a.permit().live());
        assert!(!b.permit().live());
        assert!(permits.begin("c").is_none());
    }
    #[test]
    fn queued_work_observes_absolute_expiry_without_a_remote_call() {
        let permits = Permits::default();
        let lease = permits.begin("session").unwrap();
        let permit = lease.permit();
        assert!(super::super::queued_check(&Some(permit.clone())).is_ok());
        permit.expire_at(chrono::Utc::now().timestamp_millis() - 1);
        assert!(super::super::queued_check(&Some(permit)).is_err());
    }
}
