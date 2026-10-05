//! One engine alert, independently reconciled from Run alerts, with retry after DB recovery.
use super::{HealthFailure, HealthLane, HealthSnapshot, RuntimeHealth};
use exec_domain::auth_session::AuthSessionPort;
use exec_domain::event_sink::{emit, EventScope, EventSink};
use exec_domain::store::{notifications::NotificationWrite, Store};
use std::sync::{Arc, Mutex};

pub const HEALTH_EVENT: &str = "exec://loop-engine-health";
pub const HEALTH_SOURCE: &str = "loops.engine";
pub const HEALTH_KIND: &str = "loops.engine.unhealthy";
const NEXT: &str = "Restart Exec to try again. Your saved work is kept.";
struct State {
    health: RuntimeHealth,
    announced: Option<(bool, Option<HealthFailure>)>,
    pending: bool,
    pending_alert: Option<HealthSnapshot>,
}

pub struct HealthReporter {
    store: Arc<Store>,
    events: Arc<dyn EventSink>,
    accounts: Arc<dyn AuthSessionPort>,
    state: Mutex<State>,
}
impl HealthReporter {
    pub fn new(
        store: Arc<Store>,
        events: Arc<dyn EventSink>,
        accounts: Arc<dyn AuthSessionPort>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            events,
            accounts,
            state: Mutex::new(State {
                health: RuntimeHealth::default(),
                announced: None,
                pending: true,
                pending_alert: None,
            }),
        })
    }
    /// Call once per completed pass. Panics use the same bounded counters.
    /// A failed persistence attempt retains pending state, so the first recovered
    /// DB pass restores the notice or clears it. No error text is emitted.
    pub fn record(
        &self,
        lane: HealthLane,
        outcome: Result<(), HealthFailure>,
        now_ms: i64,
    ) -> HealthSnapshot {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let snapshot = state.health.record(lane, outcome, now_ms);
        let announcement = (snapshot.healthy, snapshot.failure);
        if state.announced.as_ref() != Some(&announcement) {
            emit(
                self.events.as_ref(),
                EventScope::Everyone,
                HEALTH_EVENT,
                &snapshot,
            );
            state.announced = Some(announcement);
            state.pending = true;
        }
        if !snapshot.healthy {
            state.pending = true;
            state.pending_alert = Some(snapshot.clone());
        }
        if state.pending {
            if let Ok(Some(account)) = self.accounts.current_account() {
                // Revalidate immediately before the durable account-owned write.
                if self.accounts.validate(&account).is_ok() {
                    // A recovered DB must retain outage evidence even when its
                    // first successful pass already clears the current banner.
                    let restored = state.pending_alert.as_ref().is_none_or(|alert| {
                        persist(&self.store, &account.user_id, alert, now_ms).is_ok()
                    });
                    if restored && persist(&self.store, &account.user_id, &snapshot, now_ms).is_ok()
                    {
                        state.pending_alert = None;
                        state.pending = false;
                        emit(
                            self.events.as_ref(),
                            EventScope::Everyone,
                            "exec://notifications-changed",
                            (),
                        );
                    }
                }
            }
        }
        snapshot
    }
}
fn persist(
    store: &Store,
    user_id: &str,
    health: &HealthSnapshot,
    now_ms: i64,
) -> Result<(), String> {
    let open = if let Some(failure) = health.failure {
        vec![NotificationWrite {
            kind: HEALTH_KIND.into(),
            dedupe_key: "loop-engine:unhealthy".into(),
            subject_kind: "engine".into(),
            subject_id: "loop-engine".into(),
            group_key: None,
            project_id: None,
            reason_code: Some("engine_unhealthy".into()),
            params: serde_json::json!({
                "title": "Loops are not running", "reason": "engine_unhealthy",
                "happened": "The Loop engine could not complete three passes.",
                "issue": failure.issue(), "next": NEXT, "route": "loops",
            })
            .to_string(),
            item_count: 1,
            occurred_at_ms: health.since_ms.unwrap_or(now_ms),
        }]
    } else {
        Vec::new()
    };
    store.reconcile_notifications(user_id, "", HEALTH_SOURCE, &open, now_ms)
}

#[cfg(test)]
pub(super) fn persist_fixture(
    store: &Store,
    user: &str,
    snapshot: &HealthSnapshot,
    now: i64,
) -> Result<(), String> {
    persist(store, user, snapshot, now)
}
