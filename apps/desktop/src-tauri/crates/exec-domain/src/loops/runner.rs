//! Portable Loop runtime driver.
//!
//! This is the process-neutral heart of the Loops runtime. It was the desktop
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
use crate::paths::VisibleRoots;
use crate::store::Store;

use super::notifications::LoopNotificationDelivery;
use super::runtime::LoopRuntime;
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

/// The capabilities the Loop passes need, chosen by the host process.
pub struct LoopHost {
    pub runtime: Arc<LoopRuntime>,
    pub store: Arc<Store>,
    pub events: Arc<dyn EventSink>,
    pub gateway: Arc<dyn CloudGateway>,
    pub notifications: Arc<dyn LoopNotificationDelivery>,
    pub visible: VisibleRoots,
    pub current_user: Arc<dyn CurrentUser>,
}

type Pass = fn(Arc<LoopHost>, String) -> Pin<Box<dyn Future<Output = PassOutcome> + Send>>;

/// Starts every pass loop. Returns immediately; the loops run for the life of
/// the surrounding Tokio runtime.
pub fn start(host: Arc<LoopHost>) {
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
    spawn_pass_loop(host.clone(), "workers", |host, user| {
        Box::pin(async move {
            super::workers::worker_pass(&host.visible, host.events.clone(), &host.store, &user)
                .await
        })
    });
    spawn_pass_loop(host.clone(), "outbox", |host, user| {
        Box::pin(async move {
            super::outbox::outbox_pass(host.gateway.as_ref(), &host.store, &user).await
        })
    });
    spawn_pass_loop(host.clone(), "notifications", |host, user| {
        Box::pin(async move {
            super::notifications::notification_pass(host.notifications.as_ref(), &host.store, &user)
                .await
        })
    });
    spawn_pass_loop(host, "reaper", |host, user| {
        Box::pin(async move { super::reaper::pass(host.events.as_ref(), &host.store, &user).await })
    });
}

/// Runs one pass on every tick and every wake for as long as the runtime lives.
///
/// A pass that fails is not fatal and is not retried in a tight loop: the next
/// tick tries again. Everything a pass does is durable, so no in-memory
/// progress is at risk.
fn spawn_pass_loop(host: Arc<LoopHost>, name: &'static str, pass: Pass) {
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
