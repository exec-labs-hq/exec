//! Admission pass (`O3.1`): dispatches queued delegation items into `admitting` attempts (`T4`).
//!
//! `orchestration_delegate_admit` (`T1`) already dispatches immediately on the
//! caller's thread, but when an existing worker settles, is stopped, or a
//! daemon restarts with queued items waiting on capacity or `dependsOn`, this
//! pass advances every run with queued items into `admitting` attempts.

use exec_domain::orchestration::service::OrchestrationService;
use exec_domain::store::Store;

/// Advance all runs with durable queued delegation requests.
pub fn pass(store: &Store, service: &OrchestrationService, now_ms: i64) -> Result<u32, String> {
    let run_ids = runs_with_queued_work(store)?;
    let mut dispatched = 0u32;
    for run_id in run_ids {
        if service.dispatch(&run_id, now_ms).is_ok() {
            dispatched = dispatched.saturating_add(1);
        }
    }
    Ok(dispatched)
}

fn runs_with_queued_work(store: &Store) -> Result<Vec<String>, String> {
    let guard = store.lock_connection()?;
    let mut stmt = guard
        .prepare(
            "SELECT DISTINCT parent_run_id
               FROM orchestration_queued_requests
              WHERE parent_run_id IS NOT NULL
              ORDER BY 1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "admit_tests.rs"]
mod tests;
