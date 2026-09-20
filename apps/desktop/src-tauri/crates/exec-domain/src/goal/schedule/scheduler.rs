use std::sync::Arc;

use crate::event_sink::{emit, EventScope, EventSink};
use crate::goal::schedule::{self, ResolvedSchedule};
use crate::store::goals::{GoalScheduleAdmission, GoalScheduleSkipReason, MissedGoalOccurrence};
use crate::store::Store;

use super::runtime::GoalScheduleRuntime;
use super::{PassOutcome, GOALS_PER_PASS};

const TICK_SECONDS: i64 = 30;
const SLEEP_THRESHOLD_SECONDS: i64 = 5 * 60;

/// Decide what is due, admit it, and settle what has expired.
///
/// Deliberately crosses every organization this person belongs to. A Goal keeps
/// its own time whatever workspace is on screen, and a schedule that only ran
/// while its organization happened to be selected would be a clock that stops
/// when nobody is looking at it.
pub async fn scheduler_pass(
    runtime: &GoalScheduleRuntime,
    events: &dyn EventSink,
    store: &Arc<Store>,
    user_id: &str,
) -> PassOutcome {
    let reconcile_store = store.clone();
    let reconcile_user = user_id.to_string();
    let settled = tokio::task::spawn_blocking(move || {
        reconcile_store.reconcile_run_jobs(&reconcile_user, now_ms())
    })
    .await;
    match settled {
        Ok(Ok(changed)) if changed > 0 => emit_schedule_changed(events),
        Ok(Ok(_)) => {}
        _ => return Err("reconcile_failed"),
    }

    // The durable heartbeat, read and advanced once per pass. A gap between
    // the last recorded moment and now is evidence that no pass ran across it,
    // which is the only honest basis for telling somebody Exec was unavailable
    // when their Goal was due.
    let beat_store = store.clone();
    let beat_user = user_id.to_string();
    let previous = tokio::task::spawn_blocking(move || {
        beat_store.record_schedule_availability(&beat_user, now_ms())
    })
    .await;
    if let Ok(Ok(Some(last_seen))) = previous {
        // Two ticks of slack, so an ordinary pass that took a while is not read
        // as the process having been gone.
        let gap_ms = now_ms() - last_seen;
        if gap_ms > TICK_SECONDS * 2_000 + SLEEP_THRESHOLD_SECONDS * 1_000 {
            runtime.observed_downtime(now_ms());
        } else {
            runtime.observed_continuity(last_seen);
        }
    }
    let available_since_ms = runtime.available_since_ms();

    let list_store = store.clone();
    let list_user = user_id.to_string();
    // Only what is actually due, ordered by how long it has been due. Reading a
    // page of every Goal and filtering here is what let a Goal past the first
    // page never be examined at all.
    let Ok(Ok(due_goals)) = tokio::task::spawn_blocking(move || {
        list_store.due_scheduled_goals(&list_user, now_ms(), GOALS_PER_PASS)
    })
    .await
    else {
        return Err("due_query_failed");
    };

    let mut admitted_any = false;
    let mut failed = false;
    for record in due_goals {
        let Ok(resolved) = ResolvedSchedule::parse(&record.schedule) else {
            // A schedule that cannot be resolved is a Goal that would silently
            // never run. It is recorded once here rather than retried in silence.
            eprintln!("[goals] goal {} has an unusable schedule", record.goal_id);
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
        let goal_id = record.goal_id.clone();
        let scheduled_for = schedule::to_ms(due.scheduled_for);
        let outcome = tokio::task::spawn_blocking(move || {
            admit_store.admit_scheduled_goal_occurrence(
                &admit_user,
                &goal_id,
                scheduled_for,
                &missed,
                next,
                now_ms(),
            )
        })
        .await;
        match outcome {
            Ok(Ok(GoalScheduleAdmission::Admitted(run))) => {
                admitted_any = true;
                emit_run_changed(events, &run.id);
            }
            Ok(Ok(_)) => {}
            _ => failed = true,
        }
    }
    if admitted_any {
        emit_schedule_changed(events);
        runtime.wake();
    }
    if failed {
        return Err("admission_failed");
    }
    Ok(())
}

fn emit_schedule_changed(events: &dyn EventSink) {
    emit(
        events,
        EventScope::Everyone,
        "exec://goal-schedules-changed",
        (),
    );
}

/// The payload is an identifier only, so listeners still re-read current state.
fn emit_run_changed(events: &dyn EventSink, run_id: &str) {
    emit(
        events,
        EventScope::Everyone,
        "exec://goal-run-changed",
        serde_json::json!({ "runId": run_id }),
    );
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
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
pub fn classify_misses(
    missed: &[schedule::MissedOccurrence],
    available_since_ms: i64,
) -> Vec<MissedGoalOccurrence> {
    missed
        .iter()
        .map(|miss| MissedGoalOccurrence {
            occurrence_ms: miss.occurrence.map(schedule::to_ms),
            reason: if miss.nonexistent_local_time {
                GoalScheduleSkipReason::NonexistentLocalTime
            } else if miss.occurrence.map(schedule::to_ms) < Some(available_since_ms) {
                GoalScheduleSkipReason::ExecUnavailable
            } else {
                GoalScheduleSkipReason::SupersededByNewerOccurrence
            },
        })
        .collect()
}
