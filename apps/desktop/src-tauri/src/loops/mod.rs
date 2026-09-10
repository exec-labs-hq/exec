//! The Loops runtime: the background work that makes a schedule become a Run.
//!
//! Four bounded tasks, started once, none of them on the UI thread and none of
//! them holding a database transaction across IO:
//!
//! - the **scheduler**, which decides what is due and admits it;
//! - the **worker pool**, which prepares a Run's workspace;
//! - the **outbox pump**, which publishes what already happened;
//! - the **notification drainer**, which tells the person once;
//! - the **reaper**, which gives finished Run workspaces back to the disk.
//!
//! The scheduler runs on a tick rather than on a timer per Loop, because a timer
//! firing is not evidence that an occurrence was admitted and a timer that never
//! fired is not evidence that nothing was due. The Mac sleeps, the process is
//! restarted, the clock jumps. Every pass therefore recomputes what is due from
//! the stored schedule and the durable cursor, so the answer is the same whether
//! this is the first pass since launch or the thousandth.

pub(crate) mod commands;
pub(crate) mod reaper;
pub(crate) mod report;
pub(crate) mod schedule;
pub(crate) mod starter;

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::notifications;
use crate::store::loops::{
    Admission, ClaimedSync, MissedOccurrence, RunStatus, SkipReason, SyncTarget, WORKER_POOL_SIZE,
};
use crate::store::notifications::NotificationWrite;
use crate::store::Store;

use schedule::ResolvedSchedule;

/// How often the scheduler recomputes what is due.
///
/// Thirty seconds is far finer than any schedule a person can configure, which
/// is deliberate: the cost of a pass is one indexed query, and the benefit is
/// that a Loop due at 09:00 starts within seconds of 09:00 rather than at
/// whatever offset the process happened to launch on.
const TICK: Duration = Duration::from_secs(30);

/// A wall-clock jump larger than this, relative to the tick, means the Mac slept
/// or was suspended. It changes nothing about what is computed, because every
/// pass is already absolute; it is recorded so a person asking "why did this run
/// late" gets an answer.
const SLEEP_THRESHOLD: Duration = Duration::from_secs(5 * 60);

/// Loops examined per scheduler pass. Bounded so one person with hundreds of
/// Loops cannot make a single pass unbounded; the next pass continues.
///
/// Unlike the page this used to read, the page is now *ordered by what is due*,
/// so the bound delays the hundred-and-first due Loop by one tick instead of
/// hiding it behind whichever Loops changed most recently.
const LOOPS_PER_PASS: i64 = 100;

/// Shared handle for waking the runtime when something changes, instead of
/// waiting out the tick.
///
/// The wake is a hint. Every piece of work is durable in SQLite, so a lost wake
/// costs latency and never correctness.
pub(crate) struct LoopRuntime {
    wake: Notify,
    /// Since when Exec has been demonstrably available, in wall-clock time.
    ///
    /// A schedule cannot fire while the process is not running, and it cannot
    /// fire while the Mac is asleep. This is what an occurrence before it is
    /// measured against, and the claim it supports is deliberately modest:
    /// Exec was *unavailable* at that time. It does not claim to know which
    /// kind of unavailable - the Mac asleep, Exec not running, the machine
    /// suspended mid-tick - because nothing observable here can tell those
    /// apart, and naming one of them would be a guess presented as a fact.
    ///
    /// Two things move it. A wall-clock gap in the durable heartbeat, which is
    /// evidence that no pass ran across that interval; and an observed sleep or
    /// suspension between two ticks of this process.
    available_since_ms: AtomicI64,
    health: Mutex<HashMap<&'static str, PassHealth>>,
}

/// What one background pass has managed lately.
#[derive(Debug, Clone, Default)]
pub(crate) struct PassHealth {
    pub last_success_ms: Option<i64>,
    pub last_failure_ms: Option<i64>,
    pub last_failure_reason: Option<&'static str>,
}

impl LoopRuntime {
    pub(crate) fn new() -> Self {
        Self {
            wake: Notify::new(),
            available_since_ms: AtomicI64::new(now_ms()),
            health: Mutex::new(HashMap::new()),
        }
    }

    /// Ask the runtime to look now rather than at the next tick.
    pub(crate) fn wake(&self) {
        self.wake.notify_waiters();
    }

    fn available_since_ms(&self) -> i64 {
        self.available_since_ms.load(Ordering::Relaxed)
    }

    /// Exec has been available at least since this moment, so the watermark
    /// must not claim otherwise.
    ///
    /// Called with the last durable heartbeat when the gap since it is small
    /// enough to be ordinary. A restart that took a second is continuity, not
    /// downtime, and reporting it as downtime would blame the process for an
    /// occurrence it never missed.
    fn observed_continuity(&self, since_ms: i64) {
        let _ =
            self.available_since_ms
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                    (since_ms < current).then_some(since_ms)
                });
    }

    /// Exec was not available until this moment. Nothing scheduled could have
    /// run before it.
    ///
    /// Monotonic in one direction on purpose: a later pass observing an older
    /// gap must not move the watermark backwards and start claiming
    /// unavailability for time that has since been covered.
    fn observed_downtime(&self, until_ms: i64) {
        let _ =
            self.available_since_ms
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                    (until_ms > current).then_some(until_ms)
                });
    }

    fn record(&self, name: &'static str, outcome: Result<(), &'static str>, at_ms: i64) {
        let mut health = match self.health.lock() {
            Ok(health) => health,
            Err(poisoned) => poisoned.into_inner(),
        };
        let entry = health.entry(name).or_default();
        match outcome {
            Ok(()) => entry.last_success_ms = Some(at_ms),
            Err(reason) => {
                entry.last_failure_ms = Some(at_ms);
                entry.last_failure_reason = Some(reason);
                // A pass that failed is not fatal, and the next tick tries
                // again, but a failure nobody can see is how a scheduler stops
                // quietly. The reason code is finite and carries no content.
                eprintln!("[loops] {name} pass failed: {reason}");
            }
        }
    }

    pub(crate) fn health_snapshot(&self) -> HashMap<&'static str, PassHealth> {
        match self.health.lock() {
            Ok(health) => health.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }
}

/// Start the runtime. Returns immediately; nothing here may delay app startup.
pub(crate) fn start(app: AppHandle) {
    let runtime = Arc::new(LoopRuntime::new());
    app.manage(runtime.clone());

    spawn_pass_loop(
        app.clone(),
        runtime.clone(),
        "scheduler",
        |app, store, user| Box::pin(async move { scheduler_pass(&app, &store, &user).await }),
    );
    spawn_pass_loop(
        app.clone(),
        runtime.clone(),
        "workers",
        |app, store, user| Box::pin(async move { worker_pass(&app, &store, &user).await }),
    );
    spawn_pass_loop(
        app.clone(),
        runtime.clone(),
        "outbox",
        |app, store, user| Box::pin(async move { outbox_pass(&app, &store, &user).await }),
    );
    spawn_pass_loop(
        app.clone(),
        runtime.clone(),
        "notifications",
        |app, store, user| Box::pin(async move { notification_pass(&app, &store, &user).await }),
    );
    spawn_pass_loop(app, runtime, "reaper", |app, store, user| {
        Box::pin(async move { reaper::pass(&app, &store, &user).await })
    });
}

type Pass = fn(
    AppHandle,
    Arc<Store>,
    String,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = PassOutcome> + Send>>;

/// What a pass managed. The reason code is finite, lowercase, and carries no
/// path, objective, or command output: it is written to diagnostics and shown
/// to a person, and neither may leak content.
type PassOutcome = Result<(), &'static str>;

/// Run one pass on every tick and every wake, for as long as the app lives.
///
/// A pass that fails is not fatal and is not retried in a tight loop: the next
/// tick tries again. Everything a pass does is durable, so there is no in-memory
/// progress to lose.
fn spawn_pass_loop(app: AppHandle, runtime: Arc<LoopRuntime>, name: &'static str, pass: Pass) {
    tauri::async_runtime::spawn(async move {
        let mut last = std::time::Instant::now();
        loop {
            tokio::select! {
                _ = tokio::time::sleep(TICK) => {}
                _ = runtime.wake.notified() => {}
            }
            let elapsed = last.elapsed();
            last = std::time::Instant::now();
            if elapsed > TICK + SLEEP_THRESHOLD {
                // Not a correction, a record. Every pass is absolute, so waking
                // from sleep changes nothing about what is computed; this exists
                // so "why did this run late" has an answer - and so an
                // occurrence that passed during the gap is reported as a moment
                // Exec was not running rather than as an unexplained skip.
                eprintln!(
                    "[loops] {name} pass resumed after {}s asleep or suspended",
                    elapsed.as_secs()
                );
                runtime.observed_downtime(now_ms());
            }
            let Some((store, user_id)) = context(&app) else {
                continue;
            };
            let outcome = pass(app.clone(), store, user_id).await;
            runtime.record(name, outcome, now_ms());
        }
    });
}

/// The signed-in person and their store, or nothing.
///
/// Signed out, the runtime does nothing at all: it does not admit, prepare,
/// publish, or notify. Local Runs stay durable and resume when they sign back in.
fn context(app: &AppHandle) -> Option<(Arc<Store>, String)> {
    let store = app.try_state::<Arc<Store>>()?.inner().clone();
    let auth = app.try_state::<Arc<crate::auth::AuthService>>()?;
    let user_id = auth.current_user_id()?;
    Some((store, user_id))
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Decide what is due, admit it, and settle what has expired.
///
/// Deliberately crosses every organization this person belongs to. A Loop keeps
/// its own time whatever workspace is on screen, and a schedule that only ran
/// while its organization happened to be selected would be a clock that stops
/// when nobody is looking at it.
async fn scheduler_pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    let reconcile_store = store.clone();
    let reconcile_user = user_id.to_string();
    let settled = tauri::async_runtime::spawn_blocking(move || {
        reconcile_store.reconcile_loop_state(&reconcile_user, now_ms())
    })
    .await;
    match settled {
        Ok(Ok(changed)) if changed > 0 => emit_changed(app),
        Ok(Ok(_)) => {}
        _ => return Err("reconcile_failed"),
    }

    // The durable heartbeat, read and advanced once per pass. A gap between
    // the last recorded moment and now is evidence that no pass ran across it,
    // which is the only honest basis for telling somebody Exec was unavailable
    // when their Loop was due.
    let beat_store = store.clone();
    let beat_user = user_id.to_string();
    let previous = tauri::async_runtime::spawn_blocking(move || {
        beat_store.observe_loop_availability(&beat_user, now_ms())
    })
    .await;
    if let (Some(runtime), Ok(Ok(Some(last_seen)))) =
        (app.try_state::<Arc<LoopRuntime>>(), previous)
    {
        // Two ticks of slack, so an ordinary pass that took a while is not read
        // as the process having been gone.
        let gap_ms = now_ms() - last_seen;
        if gap_ms > (TICK.as_millis() as i64) * 2 + SLEEP_THRESHOLD.as_millis() as i64 {
            runtime.observed_downtime(now_ms());
        } else {
            runtime.observed_continuity(last_seen);
        }
    }
    let available_since_ms = app
        .try_state::<Arc<LoopRuntime>>()
        .map(|runtime| runtime.available_since_ms())
        .unwrap_or_else(now_ms);

    let list_store = store.clone();
    let list_user = user_id.to_string();
    // Only what is actually due, ordered by how long it has been due. Reading a
    // page of every Loop and filtering here is what let a Loop past the first
    // page never be examined at all.
    let Ok(Ok(due_loops)) = tauri::async_runtime::spawn_blocking(move || {
        list_store.due_scheduled_loops(&list_user, now_ms(), LOOPS_PER_PASS)
    })
    .await
    else {
        return Err("due_query_failed");
    };

    let mut admitted_any = false;
    let mut failed = false;
    for record in due_loops {
        let Some(definition) = record.schedule.as_ref() else {
            continue;
        };
        let Ok(resolved) = ResolvedSchedule::parse(definition) else {
            // A schedule that cannot be resolved is a Loop that would silently
            // never run. It is recorded once here rather than retried in silence.
            eprintln!("[loops] loop {} has an unusable schedule", record.id);
            failed = true;
            continue;
        };
        let now = chrono::Utc::now();
        // The cursor is the last occurrence already considered. Passing it as the
        // floor is what makes catch-up admit one Run rather than a week of them.
        let floor = record
            .next_due_at_ms
            .and_then(schedule::from_ms)
            .map(|next| next - chrono::Duration::milliseconds(1));
        let Some(due) = resolved.latest_due(floor, now) else {
            continue;
        };
        let next = resolved.next_after(due.scheduled_for).map(schedule::to_ms);
        let missed = classify_misses(&due.missed, available_since_ms);
        let admit_store = store.clone();
        let admit_user = user_id.to_string();
        let loop_id = record.id.clone();
        let scheduled_for = schedule::to_ms(due.scheduled_for);
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            admit_store.admit_scheduled_occurrence(
                &admit_user,
                &loop_id,
                scheduled_for,
                &missed,
                next,
                now_ms(),
            )
        })
        .await;
        match outcome {
            Ok(Ok(Admission::Admitted(_))) => admitted_any = true,
            Ok(Ok(_)) => {}
            _ => failed = true,
        }
    }
    if admitted_any {
        emit_changed(app);
        if let Some(runtime) = app.try_state::<Arc<LoopRuntime>>() {
            runtime.wake();
        }
    }
    if failed {
        return Err("admission_failed");
    }
    Ok(())
}

/// Give every passed-over occurrence the reason a person can act on.
///
/// Three genuinely different things are being distinguished. A local time that
/// never happened is a calendar fact. An occurrence from before Exec was
/// demonstrably available is a downtime fact, and it is the answer to "why did
/// this not run last night". Anything else elapsed while Exec was up, which
/// means a newer occurrence overtook it - rare, and worth naming separately
/// precisely because it points at Exec rather than at the Mac.
///
/// The downtime reason says "unavailable" and not "not running", and that
/// wording is load-bearing. The evidence is a gap in the heartbeat, and a gap
/// is consistent with the Mac asleep, Exec closed, the machine suspended, or a
/// stalled runtime. Claiming one of those specifically would be a guess a
/// person could reasonably act on and be wrong about.
fn classify_misses(
    missed: &[schedule::MissedOccurrence],
    available_since_ms: i64,
) -> Vec<MissedOccurrence> {
    missed
        .iter()
        .map(|miss| MissedOccurrence {
            occurrence_ms: miss.occurrence.map(schedule::to_ms),
            reason: if miss.nonexistent_local_time {
                SkipReason::NonexistentLocalTime
            } else if miss.occurrence.map(schedule::to_ms) < Some(available_since_ms) {
                SkipReason::ExecUnavailable
            } else {
                SkipReason::SupersededByNewerOccurrence
            },
        })
        .collect()
}

/// Claim and prepare up to a pool's worth of Runs.
///
/// Concurrency is bounded by the pool size, which bounds Git and filesystem work.
/// It is deliberately unrelated to how many Runs may exist: a ready Run owns no
/// process, so it must not hold a worker.
async fn worker_pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    let mut tasks = Vec::new();
    let mut claim_failed = false;
    // Settlement failures are collected rather than ignored. A pass that
    // claimed work, did it, and could not record the outcome has not succeeded,
    // whatever the claim and the filesystem managed.
    let settlement_failed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    for slot in 0..WORKER_POOL_SIZE {
        let worker_id = format!("worker-{slot}");
        let claim_store = store.clone();
        let claim_user = user_id.to_string();
        let claim_worker = worker_id.clone();
        let claimed = tauri::async_runtime::spawn_blocking(move || {
            claim_store.claim_loop_job(&claim_user, &claim_worker, now_ms())
        })
        .await;
        let job = match claimed {
            Ok(Ok(Some(job))) => job,
            Ok(Ok(None)) => break,
            _ => {
                claim_failed = true;
                break;
            }
        };
        let task_app = app.clone();
        let task_store = store.clone();
        let task_user = user_id.to_string();
        let task_failed = settlement_failed.clone();
        tasks.push(tauri::async_runtime::spawn(async move {
            let settlement = starter::prepare(
                task_app.clone(),
                task_store.clone(),
                task_user.clone(),
                job.clone(),
            )
            .await;
            if settlement != starter::Settlement::Ready {
                let record_store = task_store.clone();
                let record_user = task_user.clone();
                let record_job = job.clone();
                let record_settlement = settlement.clone();
                let recorded = tauri::async_runtime::spawn_blocking(move || {
                    starter::record_settlement(
                        &record_store,
                        &record_user,
                        &record_job,
                        &record_settlement,
                    )
                })
                .await;
                if !matches!(recorded, Ok(Ok(()))) {
                    task_failed.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
            emit_run_changed(&task_app, &job.run.id);
        }));
    }
    for task in tasks {
        let _ = task.await;
    }
    if claim_failed {
        return Err("claim_failed");
    }
    if settlement_failed.load(std::sync::atomic::Ordering::Relaxed) {
        return Err("settlement_failed");
    }
    Ok(())
}

/// Publish one projection per pass per claim, until the outbox is empty.
///
/// Failure never touches local execution truth. A Run that cannot be published is
/// still ready, its workspace still exists, and the person can still open it; the
/// only thing missing is what their team can see.
async fn outbox_pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    for _ in 0..LOOPS_PER_PASS {
        let claim_store = store.clone();
        let claim_user = user_id.to_string();
        // Every organization drains, not only the one on screen. Publishing is
        // background work that owes nothing to the current selection.
        let claimed = tauri::async_runtime::spawn_blocking(move || {
            claim_store.claim_loop_sync(&claim_user, "sync", now_ms())
        })
        .await;
        let work = match claimed {
            Ok(Ok(Some(work))) => work,
            Ok(Ok(None)) => return Ok(()),
            _ => return Err("outbox_claim_failed"),
        };
        let Ok(payload) = serde_json::from_str::<serde_json::Value>(&work.payload) else {
            // A payload this build cannot parse will never become parseable.
            let store = store.clone();
            let work = work.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                store.fail_loop_sync(
                    work.target,
                    &work.target_id,
                    "payload_unreadable",
                    false,
                    now_ms(),
                )
            })
            .await;
            continue;
        };
        let result = match work.target {
            SyncTarget::Loop => {
                crate::cloud_api::loops::publish_loop(
                    app,
                    &work.organization_id,
                    &work.target_id,
                    payload,
                )
                .await
            }
            SyncTarget::Run => {
                crate::cloud_api::loops::publish_run(
                    app,
                    &work.organization_id,
                    &work.loop_id,
                    &work.target_id,
                    payload,
                )
                .await
            }
        };
        // A publish whose outcome could not be recorded leaves the row
        // claimed until its lease expires. That is safe, and it is also the
        // definition of this pass not having succeeded.
        if !settle_sync(store, work, result).await {
            return Err("outbox_settlement_failed");
        }
    }
    Ok(())
}

async fn settle_sync(
    store: &Arc<Store>,
    work: ClaimedSync,
    result: Result<(), crate::reliability::ServiceError>,
) -> bool {
    let store = store.clone();
    let settled = tauri::async_runtime::spawn_blocking(move || match result {
        Ok(()) => store.acknowledge_loop_sync(
            work.target,
            &work.target_id,
            work.payload_version,
            now_ms(),
        ),
        Err(error) => {
            // The server's own answer decides. A permanent refusal dead-letters
            // now: retrying a request that has already been refused helps nobody
            // and buries the reason under a wall of attempts.
            let code = bounded_reason(&error.code);
            store.fail_loop_sync(
                work.target,
                &work.target_id,
                &code,
                error.retryable,
                now_ms(),
            )
        }
    })
    .await;
    matches!(settled, Ok(Ok(())))
}

/// Reason codes are stored and shown. Keep them short, lowercase, and free of
/// anything a server might have echoed back.
fn bounded_reason(code: &str) -> String {
    let cleaned: String = code
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "publish_failed".to_string()
    } else {
        cleaned
    }
}

/// Put what Loops knows into the inbox, then let the inbox decide who to tell.
///
/// Two paths, because Loops has two kinds of fact.
///
/// Something that *happened* - a Run became ready - comes from the durable
/// effect queue, keyed by the Run and its version, so a pass that runs twice
/// writes one row.
///
/// Something that is *true right now* - a Run is blocked, failed, or out of
/// time and nobody has acknowledged it - is reconciled from the Run rows
/// themselves. That is what makes retrying a Run, acknowledging it, or deleting
/// its Loop close the notification without any of them having to remember to.
async fn notification_pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    let claim_store = store.clone();
    let claim_user = user_id.to_string();
    let Ok(Ok(happened)) = tauri::async_runtime::spawn_blocking(move || {
        claim_store.claim_loop_notifications(&claim_user, now_ms())
    })
    .await
    else {
        return Err("notification_claim_failed");
    };

    let write_store = store.clone();
    let write_user = user_id.to_string();
    let recorded = tauri::async_runtime::spawn_blocking(move || {
        let now = now_ms();
        for notice in happened {
            // Only the event. The conditions are reconciled below, and writing
            // them from here as well would be two owners for one row.
            if notice.status != RunStatus::Ready {
                continue;
            }
            let write = NotificationWrite {
                kind: "loops.run.ready".into(),
                dedupe_key: format!("loops.run.ready:{}:{}", notice.run_id, notice.run_version),
                subject_kind: "loop_run".into(),
                subject_id: notice.run_id.clone(),
                group_key: Some(format!("loop:{}", notice.loop_id)),
                project_id: Some(notice.project_id.clone()),
                reason_code: None,
                params: params_for(&notice.loop_name, &notice.loop_id),
                item_count: 1,
                occurred_at_ms: now,
            };
            write_store.upsert_notification(&write_user, &notice.organization_id, &write, now)?;
        }
        Ok::<(), String>(())
    })
    .await;
    if !matches!(recorded, Ok(Ok(()))) {
        return Err("notification_write_failed");
    }

    let condition_store = store.clone();
    let condition_user = user_id.to_string();
    let Ok(Ok(open)) = tauri::async_runtime::spawn_blocking(move || {
        condition_store.open_loop_conditions(&condition_user)
    })
    .await
    else {
        // Unknown is not resolved. Without an answer from the source, nothing
        // is reconciled - clearing alerts on a failed read would be a lie the
        // person cannot see.
        return Err("notification_conditions_failed");
    };

    let reconcile_store = store.clone();
    let reconcile_user = user_id.to_string();
    let reconciled = tauri::async_runtime::spawn_blocking(move || {
        let now = now_ms();
        // Grouped by workspace, because the inbox is per workspace and
        // reconciling one must not close another's rows. Every workspace this
        // account has Loops in is reconciled on every pass, including the ones
        // with nothing open - that empty answer is what closes the last row.
        let mut by_organization: HashMap<String, Vec<NotificationWrite>> = HashMap::new();
        for condition in open {
            by_organization
                .entry(condition.organization_id.clone())
                .or_default()
                .push(condition_write(&condition));
        }
        for organization_id in reconcile_store.loop_organizations(&reconcile_user)? {
            let writes = by_organization.remove(&organization_id).unwrap_or_default();
            reconcile_store.reconcile_notifications(
                &reconcile_user,
                &organization_id,
                "loops",
                &writes,
                now,
            )?;
        }
        Ok::<(), String>(())
    })
    .await;
    if !matches!(reconciled, Ok(Ok(()))) {
        return Err("notification_reconcile_failed");
    }

    // Whether anybody is interrupted about any of it is not Loops' decision.
    notifications::pass(app, store, user_id).await
}

/// The subject's own name, for the one banner and for a list that must not
/// join back to the Loop to render a line.
fn params_for(loop_name: &str, loop_id: &str) -> String {
    serde_json::json!({ "label": loop_name, "loopId": loop_id }).to_string()
}

fn condition_write(condition: &crate::store::loops::OpenLoopCondition) -> NotificationWrite {
    let kind = match condition.status {
        RunStatus::Failed => "loops.run.failed",
        RunStatus::TimeLimitExceeded => "loops.run.time_limit",
        _ => "loops.run.blocked",
    };
    NotificationWrite {
        kind: kind.into(),
        // Keyed on the Run, so a condition observed on every pass for a week is
        // one row that has been true for a week.
        dedupe_key: format!("{kind}:{}", condition.run_id),
        subject_kind: "loop_run".into(),
        subject_id: condition.run_id.clone(),
        group_key: Some(format!("loop:{}", condition.loop_id)),
        project_id: Some(condition.project_id.clone()),
        reason_code: condition.reason_code.clone(),
        params: params_for(&condition.loop_name, &condition.loop_id),
        item_count: 1,
        occurred_at_ms: condition.occurred_at_ms,
    }
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit("exec://loops-changed", ());
}

fn emit_run_changed(app: &AppHandle, run_id: &str) {
    // Bounded and free of objective text, paths, and command output: an event is
    // a hint to refetch, never a carrier of content.
    let _ = app.emit(
        "exec://loop-run-changed",
        serde_json::json!({ "runId": run_id }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn miss(at_ms: i64) -> schedule::MissedOccurrence {
        schedule::MissedOccurrence {
            occurrence: schedule::from_ms(at_ms),
            nonexistent_local_time: false,
        }
    }

    /// The reason a person reads has to be one the evidence supports.
    ///
    /// A gap in Exec's own record of doing background work proves it was not
    /// working. It does not prove which kind of not working, so the reason says
    /// unavailable and stops there.
    #[test]
    fn an_occurrence_before_exec_was_available_is_reported_as_unavailable() {
        let watermark = 1_757_000_000_000;
        let classified = classify_misses(
            &[
                miss(watermark - 60_000),
                miss(watermark + 60_000),
                schedule::MissedOccurrence {
                    occurrence: None,
                    nonexistent_local_time: true,
                },
            ],
            watermark,
        );
        assert_eq!(
            classified
                .iter()
                .map(|entry| entry.reason.as_str())
                .collect::<Vec<_>>(),
            vec![
                "exec_unavailable",
                "superseded_by_newer_occurrence",
                "nonexistent_local_time",
            ],
        );
    }

    /// A pass that could not record what it did has not succeeded.
    ///
    /// Settlement errors used to be dropped on the floor, after which the pass
    /// returned success: the diagnostics could report a healthy scheduler while
    /// no state was being committed at all, which is the one failure they
    /// existed to catch. Claim, execution, and settlement all reach health now,
    /// and this is the accounting they reach it through.
    #[test]
    fn health_reflects_a_settlement_that_could_not_be_recorded() {
        let runtime = LoopRuntime::new();
        let at = 1_757_000_000_000;

        runtime.record("workers", Ok(()), at);
        let healthy = runtime.health_snapshot();
        let entry = healthy.get("workers").expect("the pass is recorded");
        assert_eq!(entry.last_success_ms, Some(at));
        assert_eq!(entry.last_failure_reason, None);

        runtime.record("workers", Err("settlement_failed"), at + 1_000);
        let failing = runtime.health_snapshot();
        let entry = failing.get("workers").expect("the pass is recorded");
        assert_eq!(entry.last_failure_reason, Some("settlement_failed"));
        assert!(
            entry.last_failure_ms > entry.last_success_ms,
            "the most recent word has to be the failure, or the surface says healthy",
        );
    }

    /// The watermark only ever moves in the direction that makes fewer claims.
    ///
    /// A later pass noticing an older gap must not push it backwards and start
    /// blaming downtime for occurrences that were already covered, and evidence
    /// of continuity must not be able to erase an observed gap.
    #[test]
    fn the_availability_watermark_never_moves_the_wrong_way() {
        let runtime = LoopRuntime::new();
        let base = runtime.available_since_ms();

        runtime.observed_continuity(base - 600_000);
        assert_eq!(
            runtime.available_since_ms(),
            base - 600_000,
            "evidence that Exec was already running extends availability backwards",
        );

        runtime.observed_downtime(base);
        assert_eq!(
            runtime.available_since_ms(),
            base,
            "an observed gap moves it forward",
        );

        runtime.observed_downtime(base - 300_000);
        assert_eq!(
            runtime.available_since_ms(),
            base,
            "an older gap does not un-observe a newer one",
        );
    }
}
