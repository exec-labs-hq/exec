//! What a Loop agent can read: its own Run, and only its own Loop's past.

use super::pause_fixtures::{fixture, NOW};
use crate::store::Store;

fn add_run(store: &Store, id: &str, attempt: i64, pursuit: &str, phase: &str, extra: &str) {
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
               thread_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
             VALUES('{id}','loop-1',1,'user-1','','repo-1',{attempt},'schedule','thread-1','{phase}','b',60,1,{attempt}000,1,'{pursuit}');
             {extra}"
        ))
        .unwrap();
}

fn old_pursuit(store: &Store, id: &str, attempt: i64, outcome_sql: &str) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(&format!(
            "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
               thread_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id,ended_at_ms)
             VALUES('{id}','loop-1',1,'user-1','','repo-1',{attempt},'schedule','thread-1','settled','failed','b',60,1,{attempt}000,1,'{id}',{attempt}500);
             UPDATE runs SET {outcome_sql} WHERE id='{id}';"
        ))
        .unwrap();
}

#[test]
fn status_is_the_callers_own_run_and_nothing_else() {
    let store = fixture(Some("enabled"), None);
    let status = store.loop_status("user-1", "run-1").unwrap().unwrap();
    assert_eq!(
        (
            status.loop_info.name.as_str(),
            status.loop_info.goal.as_str()
        ),
        ("Nightly", "Keep CI green")
    );
    assert_eq!(
        (
            status.run.number,
            status.run.pursuit_run,
            status.run.time_limit_seconds
        ),
        (1, 1, Some(3600))
    );
    assert_eq!(status.workspace.unwrap().branch, "main");
    assert!(status.previous.is_none() && status.plan.is_none());
    assert!(
        store.loop_status("user-2", "run-1").unwrap().is_none(),
        "another person's Run is not found"
    );
    assert!(store.loop_status("user-1", "nope").unwrap().is_none());
}

#[test]
fn status_names_the_previous_run_of_the_pursuit_and_counts_this_one() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE runs SET phase='settled',outcome='succeeded',verdict='continue',verdict_summary='Lint fixed.' WHERE id='run-1';")
        .unwrap();
    add_run(
        &store,
        "run-2",
        2,
        "pursuit-1",
        "running",
        "UPDATE runs SET previous_run_id='run-1' WHERE id='run-2';",
    );
    let status = store.loop_status("user-1", "run-2").unwrap().unwrap();
    assert_eq!(status.run.pursuit_run, 2);
    let previous = status.previous.unwrap();
    assert_eq!(
        (previous.status.as_str(), previous.summary.as_str()),
        ("continue", "Lint fixed.")
    );
}

#[test]
fn history_lists_earlier_pursuits_newest_first_with_a_status_each() {
    let store = fixture(Some("enabled"), None);
    old_pursuit(
        &store,
        "old-a",
        10,
        "outcome='succeeded',verdict='achieved',verdict_summary='Done A.'",
    );
    old_pursuit(
        &store,
        "old-b",
        11,
        "outcome='failed',pause_code='time_limit',pause_summary='Out of time.'",
    );
    old_pursuit(
        &store,
        "old-c",
        12,
        "outcome='failed',pause_code='blocked',pause_summary='Needs a database.'",
    );
    old_pursuit(&store, "old-d", 13, "outcome='stopped'");
    let history = store.loop_history("user-1", "run-1", 10).unwrap().unwrap();
    let statuses: Vec<_> = history
        .iter()
        .map(|pursuit| pursuit.status.as_str())
        .collect();
    assert_eq!(statuses, ["stopped", "needs_you", "timed_out", "achieved"]);
    assert_eq!(history[3].summary, "Done A.");
    assert_eq!(history[2].summary, "Out of time.");
    assert!(history.iter().all(|pursuit| pursuit.runs == 1));
}

#[test]
fn history_excludes_the_current_pursuit_and_bounds_its_size() {
    let store = fixture(Some("enabled"), None);
    for number in 0..12 {
        old_pursuit(
            &store,
            &format!("old-{number}"),
            10 + number,
            "outcome='succeeded',verdict='achieved',verdict_summary='ok'",
        );
    }
    assert_eq!(
        store
            .loop_history("user-1", "run-1", 99)
            .unwrap()
            .unwrap()
            .len(),
        10
    );
    assert_eq!(
        store
            .loop_history("user-1", "run-1", 0)
            .unwrap()
            .unwrap()
            .len(),
        1
    );
    let history = store.loop_history("user-1", "run-1", 10).unwrap().unwrap();
    assert!(history
        .iter()
        .all(|pursuit| pursuit.started_at_ms != 1_000 || pursuit.runs != 1));
}

#[test]
fn history_carries_the_stored_report_cut_to_sixteen_kib_and_never_leaks_another_loop() {
    let store = fixture(Some("enabled"), None);
    old_pursuit(
        &store,
        "old-a",
        10,
        "outcome='succeeded',verdict='achieved',verdict_summary='Done.'",
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO loop_run_reports(run_id,markdown,created_at_ms) VALUES('old-a',?1,1)",
            [&"é".repeat(20_000)],
        )
        .unwrap();
    let report = store.loop_history("user-1", "run-1", 3).unwrap().unwrap()[0]
        .report
        .clone()
        .unwrap();
    assert!(
        report.len() <= 16 * 1024 && report.starts_with('é'),
        "cut on a character boundary"
    );
    assert!(store.loop_history("user-2", "run-1", 3).unwrap().is_none());
    let _ = NOW;
}
