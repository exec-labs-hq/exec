//! Portable Goal schedule runtime driver.
//!
//! This is the process-neutral heart of the Goal schedule runtime. It was the desktop
//! shell's `lifecycle::start`; moving it here lets both the GUI and `execd` own
//! the same schedule loop without a Tauri dependency. Each pass recomputes work
//! from durable state on every tick, so sleep, restart, and wall-clock jumps
//! affect latency, not correctness. Nothing here blocks startup.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use crate::cloud_api::CloudGateway;
use crate::event_sink::EventSink;
use crate::store::Store;

use super::notifications::GoalNotificationDelivery;
use super::runtime::GoalScheduleRuntime;
use super::PassOutcome;

/// How often the scheduler recomputes what is due. Finer than any configurable
/// schedule; one indexed query per pass buys punctual starts.
const TICK: Duration = Duration::from_secs(30);

/// A wall-clock jump larger than this, relative to the tick, means the machine
/// slept. It changes nothing computed (every pass is absolute) and is only
/// recorded so "why did this run late" has an answer.
const SLEEP_THRESHOLD: Duration = Duration::from_secs(5 * 60);

/// Resolves the currently active person, or nothing when signed out.
///
/// Signed out, every pass is skipped and local Runs stay durable until sign-in.
/// The desktop backs this with its auth service; `execd` backs it with the
/// principal of the connection that owns the session.
pub trait CurrentUser: Send + Sync {
    fn current_user_id(&self) -> Option<String>;
}

/// Resolves the signed-in user and the organization selected by that session.
///
/// Projection credentials are organization-bound, so an outbox pass must never
/// attempt rows owned by another organization. A missing organization simply
/// leaves all rows pending until the user selects one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalProjectionScope {
    pub user_id: String,
    pub organization_id: Option<String>,
}

pub trait CurrentGoalProjectionScope: Send + Sync {
    fn current_goal_projection_scope(&self) -> Option<GoalProjectionScope>;
}

/// The capabilities the Goal schedule passes need, chosen by the host process.
pub struct GoalScheduleHost {
    pub runtime: Arc<GoalScheduleRuntime>,
    pub store: Arc<Store>,
    pub events: Arc<dyn EventSink>,
    pub notifications: Arc<dyn GoalNotificationDelivery>,
    pub cloud: Arc<dyn CloudGateway>,
    pub current_user: Arc<dyn CurrentUser>,
    pub projection_scope: Arc<dyn CurrentGoalProjectionScope>,
}

type Pass = fn(Arc<GoalScheduleHost>, String) -> Pin<Box<dyn Future<Output = PassOutcome> + Send>>;

/// Starts every pass loop. Returns immediately; the passes run for the life of
/// the surrounding Tokio runtime.
pub fn start(host: Arc<GoalScheduleHost>) {
    spawn_pass_loop(host.clone(), "scheduler", |host, user| {
        Box::pin(async move {
            super::scheduler::scheduler_pass(
                &host.runtime,
                host.events.as_ref(),
                &host.store,
                &user,
            )
            .await
        })
    });
    spawn_pass_loop(host.clone(), "notifications", |host, user| {
        Box::pin(async move {
            super::notifications::notification_pass(host.notifications.as_ref(), &host.store, &user)
                .await
        })
    });
    spawn_pass_loop(host.clone(), "projection_outbox", |host, user| {
        Box::pin(async move {
            let Some(scope) = host.projection_scope.current_goal_projection_scope() else {
                return Ok(());
            };
            if scope.user_id != user {
                return Err("goal_projection_scope_mismatch");
            }
            let Some(organization_id) = scope.organization_id else {
                return Ok(());
            };
            let claim_store = host.store.clone();
            let claim_user = user.clone();
            let claim_organization = organization_id.clone();
            let claimed = tokio::task::spawn_blocking(move || {
                claim_store.claim_unassigned_goal_projections(
                    &claim_user,
                    &claim_organization,
                    now_ms(),
                )
            })
            .await;
            if !matches!(claimed, Ok(Ok(_))) {
                return Err("goal_projection_claim_failed");
            }
            super::outbox::outbox_pass(host.cloud.as_ref(), &host.store, &user, &organization_id)
                .await
        })
    });
}

/// Runs one pass on every tick and every wake for as long as the runtime lives.
///
/// A pass that fails is not fatal and is not retried in a tight loop: the next
/// tick tries again. Everything a pass does is durable, so no in-memory
/// progress is at risk.
fn spawn_pass_loop(host: Arc<GoalScheduleHost>, name: &'static str, pass: Pass) {
    tokio::spawn(async move {
        let mut last = std::time::Instant::now();
        loop {
            tokio::select! {
                _ = tokio::time::sleep(TICK) => {}
                _ = host.runtime.wait_for_wake() => {}
            }
            let elapsed = last.elapsed();
            last = std::time::Instant::now();
            if elapsed > TICK + SLEEP_THRESHOLD {
                eprintln!(
                    "[loops] {name} pass resumed after {}s asleep or suspended",
                    elapsed.as_secs()
                );
                host.runtime.observed_downtime(now_ms());
            }
            let Some(user_id) = host.current_user.current_user_id() else {
                continue;
            };
            let outcome = pass(host.clone(), user_id).await;
            host.runtime.record(name, outcome, now_ms());
        }
    });
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
