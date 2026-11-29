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

mod achieved_archive;
mod claim;
mod effects;
mod engine;
mod health;
mod health_cursor;
mod process;
mod remind;
mod restart_recovery;
mod settle;
mod start_lane;
pub(crate) mod worker_owner;
mod workspace;

#[cfg(test)]
mod close_archive_retention_tests;
#[cfg(test)]
mod close_failed_recovery_tests;
#[cfg(test)]
mod close_failed_tests;
#[cfg(test)]
mod close_finalization_tests;
#[cfg(all(test, unix))]
mod close_native_ack_tests;
#[cfg(test)]
mod engine_tests;
#[cfg(test)]
mod health_fairness_tests;
#[cfg(test)]
mod health_tests;
#[cfg(test)]
mod pass_checked_tests;
#[cfg(test)]
mod project_delete_tests;
#[cfg(test)]
mod real_agent_tests;
#[cfg(test)]
mod remind_tests;
#[cfg(test)]
mod restart_recovery_tests;
#[cfg(test)]
mod settle_tests;
#[cfg(test)]
mod start_lane_checked_tests;
#[cfg(test)]
mod test_support;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::event_sink::EventSink;
use exec_domain::sessions::service::SessionService;

use self::effects::DaemonSessionEffects;
use self::engine::Engine;
use crate::lifecycle::{HealthFailure, HealthLane, HealthReporter};
use crate::services::Services;
use worker_owner::{StopToken, WorkerOwner};

/// Agents that may be started or stopped at the same time, per lane.
const START_LANES: usize = 3;
const PASS_INTERVAL: Duration = Duration::from_secs(1);
/// Reminders can wait on a slow agent, so they run apart from the passes and less often.
const REMINDER_INTERVAL: Duration = Duration::from_secs(5);

/// Owns every engine writer. Shutdown joins it before closing the Store.
pub struct LoopEngine {
    pub(crate) workers: WorkerOwner,
}

/// Observe once per completed lane pass, including a caught panic. Every idle
/// wait uses the same stop token so shutdown interrupts even the health tick.
fn lane(
    owner: &mut WorkerOwner,
    name: &str,
    health: Arc<HealthReporter>,
    health_lane: HealthLane,
    clock: Arc<dyn exec_domain::Clock>,
    mut step: impl FnMut(&StopToken) -> Result<Duration, HealthFailure> + Send + 'static,
) -> std::io::Result<()> {
    owner.spawn(name, move |stop| {
        while !stop.is_stopped() {
            let result =
                catch_unwind(AssertUnwindSafe(|| step(&stop))).unwrap_or(Err(HealthFailure::Panic));
            health.record(
                health_lane,
                result.as_ref().map(|_| ()).map_err(|error| *error),
                clock.now_millis(),
            );
            let delay = result.unwrap_or(PASS_INTERVAL);
            if stop.wait(delay) {
                break;
            }
        }
    })
}

/// Start the engine and its session workers.
pub(crate) fn start(
    services: &Services,
    health: Arc<HealthReporter>,
    previous: crate::lifecycle::PreviousExit,
) -> std::io::Result<LoopEngine> {
    let mut workers = WorkerOwner::new();
    let effects = Arc::new(DaemonSessionEffects {
        accounts: services.accounts.clone(),
        store: services.store.clone(),
        harness: services.harness.clone(),
        sandbox: services.sandbox.clone(),
        tasks: services.tasks.clone(),
        runtime: services.runtime.clone(),
        roots: services.visible_roots.clone(),
        clock: services.clock.clone(),
    });
    let sessions = Arc::new(SessionService::new(services.store.clone(), effects.clone()));
    let engine = Arc::new(Engine {
        store: services.store.clone(),
        health_cursor: std::sync::Mutex::default(),
        archive: Arc::new(achieved_archive::DaemonArchive::from_services(services)),
        sessions: sessions.clone(),
        effects,
        events: services.events.clone() as Arc<dyn EventSink>,
        clock: services.clock.clone(),
        home: std::env::var("HOME").ok(),
    });
    engine
        .recover_after_restart_with(previous.wording())
        .map_err(std::io::Error::other)?;
    for index in 0..START_LANES {
        let sessions = sessions.clone();
        let lane_id = [HealthLane::Start0, HealthLane::Start1, HealthLane::Start2][index];
        lane(
            &mut workers,
            &format!("exec-session-start-{index}"),
            health.clone(),
            lane_id,
            services.clock.clone(),
            move |_| start_lane::step(&sessions),
        )?;
    }
    let closer = sessions.clone();
    lane(
        &mut workers,
        "exec-session-stop",
        health.clone(),
        HealthLane::Stop,
        services.clock.clone(),
        move |_| {
            Ok(
                if closer
                    .run_stops_checked()
                    .map_err(|_| HealthFailure::Write)?
                {
                    Duration::ZERO
                } else {
                    PASS_INTERVAL
                },
            )
        },
    )?;
    let passes = engine.clone();
    let sandbox_reaper = services.sandbox.clone();
    lane(
        &mut workers,
        "exec-loop-engine",
        health.clone(),
        HealthLane::Pass,
        services.clock.clone(),
        move |_| {
            // Recovery runs synchronously before any lane can admit or start work;
            // see the separate recovery/pass Result seam patch.
            sandbox_reaper.reap_settled_sessions(passes.now_ms());
            passes.pass_checked().map_err(|_| HealthFailure::Read)?;
            Ok(PASS_INTERVAL)
        },
    )?;
    let archives = engine.clone();
    lane(
        &mut workers,
        "exec-loop-archive",
        health.clone(),
        HealthLane::Archive,
        services.clock.clone(),
        move |_| {
            let changed = achieved_archive::reconcile_achieved_archives(
                &archives.store,
                archives.archive.as_ref(),
                archives.now_ms(),
            )
            .map_err(|_| HealthFailure::Write)?;
            for run in changed {
                archives.changed(&run);
            }
            Ok(PASS_INTERVAL)
        },
    )?;
    let checks = engine.clone();
    lane(
        &mut workers,
        "exec-loop-health",
        health.clone(),
        HealthLane::Health,
        services.clock.clone(),
        move |_| {
            checks.health().map_err(|_| HealthFailure::Read)?;
            Ok(Duration::from_secs(10))
        },
    )?;
    let reminders = engine.clone();
    lane(
        &mut workers,
        "exec-loop-reminders",
        health,
        HealthLane::Reminder,
        services.clock.clone(),
        move |_| {
            reminders
                .remind_checked()
                .map_err(|_| HealthFailure::Write)?;
            Ok(REMINDER_INTERVAL)
        },
    )?;
    Ok(LoopEngine { workers })
}

#[cfg(test)]
mod project_child_stop_tests;
