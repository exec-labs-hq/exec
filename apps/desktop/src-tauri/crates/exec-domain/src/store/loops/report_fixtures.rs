//! Shared fixtures for the Loop report tests.

use super::pause_fixtures::{fixture, NOW};
use super::report_types::{ReportOutcome, ReportRequest};
use crate::loops::verdict::Verdict;
use crate::store::Store;

pub(super) fn report(
    store: &Store,
    status: Verdict,
    summary: &str,
    body: Option<&str>,
    now: i64,
) -> ReportOutcome {
    store
        .report_loop_run(&ReportRequest {
            user_id: "user-1",
            run_id: "run-1",
            status,
            summary,
            report: body,
            now_ms: now,
            home: None,
        })
        .unwrap()
}

pub(super) fn ready_fixture(schedule: Option<&str>) -> Store {
    let store = fixture(schedule, None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE loops SET harness_id='codex',plan_policy='none' WHERE id='loop-1';
             UPDATE runs SET pursuit_deadline_at_ms={}, trigger='manual' WHERE id='run-1';",
            NOW + 3_600_000
        ))
        .unwrap();
    store
}

pub(super) fn accepted(outcome: ReportOutcome) -> super::report_types::Accepted {
    match outcome {
        ReportOutcome::Accepted(accepted) => accepted,
        other => panic!("not accepted: {other:?}"),
    }
}
