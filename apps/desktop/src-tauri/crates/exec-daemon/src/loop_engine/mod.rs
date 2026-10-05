//! The Loop engine: it starts agents for admitted Runs and ends what is over.
//!
//! ```text
//!   scheduler / Run now ──▶ Run (queued) ──▶ engine claim ──▶ SessionService (workers)
//!                                                               │ workspace, session, prompt
//!                              engine bind ◀── prompted ◀───────┘
//!   agent ── loop_report ──▶ settled ──▶ engine close ──▶ stop the session
//! ```
//!
//! The engine never waits on slow work: the session workers own that. Each pass
//! reads durable state, does one bounded step, and can be run again after any crash.

mod claim;
mod effects;
mod engine;
mod health;
mod process;
mod remind;
mod settle;
mod workspace;

#[cfg(test)]
mod engine_tests;
#[cfg(test)]
mod health_tests;
#[cfg(test)]
mod remind_tests;
#[cfg(test)]
mod settle_tests;
#[cfg(test)]
mod test_support;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::event_sink::EventSink;
use exec_domain::sessions::service::SessionService;

use self::effects::DaemonSessionEffects;
use self::engine::Engine;
use crate::services::Services;

/// Agents that may be started or stopped at the same time, per lane.
const START_LANES: usize = 3;
const PASS_INTERVAL: Duration = Duration::from_secs(1);
/// Reminders can wait on a slow agent, so they run apart from the passes and less often.
const REMINDER_INTERVAL: Duration = Duration::from_secs(5);

/// Keeps the engine's threads running. Dropping it asks them to stop.
pub struct LoopEngine {
    stop: Arc<AtomicBool>,
}

impl Drop for LoopEngine {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Run `step` until `stop`, surviving a panic in it. A lane that died on one
/// bad request would silently stop every later Loop from starting.
fn lane(name: String, stop: Arc<AtomicBool>, mut step: impl FnMut() + Send + 'static) {
    let spawned = std::thread::Builder::new()
        .name(name.clone())
        .spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                if catch_unwind(AssertUnwindSafe(&mut step)).is_err() {
                    eprintln!("[execd] {name} recovered from a panic");
                    std::thread::sleep(PASS_INTERVAL);
                }
            }
        });
    if let Err(error) = spawned {
        eprintln!("[execd] a Loop engine thread could not start: {error}");
    }
}

/// Start the engine and its session workers.
pub(crate) fn start(services: &Services) -> LoopEngine {
    let stop = Arc::new(AtomicBool::new(false));
    let effects = Arc::new(DaemonSessionEffects {
        accounts: services.accounts.clone(),
        store: services.store.clone(),
        harness: services.harness.clone(),
        tasks: services.tasks.clone(),
        runtime: services.runtime.clone(),
        roots: services.visible_roots.clone(),
        clock: services.clock.clone(),
    });
    let sessions = Arc::new(SessionService::new(services.store.clone(), effects.clone()));
    let engine = Arc::new(Engine {
        store: services.store.clone(),
        sessions: sessions.clone(),
        effects,
        events: services.events.clone() as Arc<dyn EventSink>,
        clock: services.clock.clone(),
        home: std::env::var("HOME").ok(),
    });
    for index in 0..START_LANES {
        let sessions = sessions.clone();
        lane(
            format!("exec-session-start-{index}"),
            stop.clone(),
            move || {
                if !sessions.run_one_start() {
                    sessions.wait_for_work(PASS_INTERVAL);
                }
            },
        );
    }
    let closer = sessions.clone();
    lane("exec-session-stop".to_string(), stop.clone(), move || {
        if !closer.run_stops() {
            closer.wait_for_work(PASS_INTERVAL);
        }
    });
    let passes = engine.clone();
    let mut first = true;
    lane("exec-loop-engine".to_string(), stop.clone(), move || {
        if std::mem::take(&mut first) {
            passes.recover_after_restart();
        }
        passes.pass();
        std::thread::sleep(PASS_INTERVAL);
    });
    let health = engine.clone();
    lane("exec-loop-health".to_string(), stop.clone(), move || {
        if let Err(error) = health.health() {
            health.log("health_failed", "", &error);
        }
        std::thread::sleep(Duration::from_secs(10));
    });
    let reminders = engine.clone();
    lane("exec-loop-reminders".to_string(), stop.clone(), move || {
        reminders.remind();
        std::thread::sleep(REMINDER_INTERVAL);
    });
    LoopEngine { stop }
}
