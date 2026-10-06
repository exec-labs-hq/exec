//! A failed cleanup keeps its durable stop and reports the exact owned Run.
use super::test_support::{add_queued_run, world, World, NOW};
use exec_domain::loops::{failure::PauseCode, verdict::Verdict};
use exec_domain::store::loops::ReportRequest;

pub(super) fn achieved() -> World {
    let world = world();
    add_queued_run(&world.store, 1);
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    world
        .store
        .report_loop_run(&ReportRequest {
            user_id: "user-1",
            run_id: "run-1",
            status: Verdict::Achieved,
            summary: "Verified result.",
            report: Some("# Saved result"),
            now_ms: NOW,
            home: None,
        })
        .unwrap();
    world.engine.pass();
    world.effects.fail(
        "close_conversation",
        PauseCode::CloseFailed,
        "fixture failure",
    );
    world
}

pub(super) fn alerts(world: &World) -> i64 {
    world.store.lock_connection().unwrap().query_row(
        "SELECT COUNT(*) FROM notifications WHERE user_id='user-1' AND subject_id='run-1' AND reason_code='close_failed'",
        [], |row| row.get(0),
    ).unwrap()
}

#[test]
fn close_failure_after_five_tries_notifies_without_rewriting_the_report() {
    let world = achieved();
    let before = world.run_text(
        "run-1",
        "phase||'|'||outcome||'|'||verdict||'|'||verdict_summary||'|'||ended_at_ms",
    );
    for _ in 0..4 {
        assert!(world.sessions.run_stops_checked().is_err());
        assert_eq!(
            alerts(&world),
            0,
            "four failed closes do not report the fifth"
        );
    }
    assert!(world.sessions.run_stops_checked().is_err());
    assert_eq!(
        alerts(&world),
        1,
        "five actual failed closes produce one Run alert"
    );
    assert_eq!(
        world.run_text(
            "run-1",
            "phase||'|'||outcome||'|'||verdict||'|'||verdict_summary||'|'||ended_at_ms"
        ),
        before
    );
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_none());
    let page = world
        .store
        .loop_run_page("user-1", "loop-1", "run-1", NOW)
        .unwrap()
        .unwrap();
    assert_eq!(page.report.as_deref(), Some("# Saved result"));
    assert!(
        !page.resume.allowed,
        "an accepted report is not made resumable by failed cleanup"
    );
    assert_eq!(
        page.events
            .iter()
            .filter(|event| event.code.as_deref() == Some("close_failed"))
            .count(),
        1
    );
}

#[test]
fn failed_cleanup_is_finite_and_restart_can_finish_the_pending_stop() {
    let world = achieved();
    for _ in 0..25 {
        assert!(world.sessions.run_stops_checked().is_err());
    }
    assert_eq!(alerts(&world), 1);
    let count: i64 = world
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM loop_run_events WHERE run_id='run-1' AND code='close_failed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1, "only one human-readable cleanup failure is saved");
    assert_eq!(
        world.effects.count("close_conversation"),
        5,
        "this daemon epoch never makes a sixth close attempt"
    );
    *world.effects.fail_at.lock().unwrap() = None;
    assert!(
        world.sessions.run_stops_checked().is_err(),
        "recovery does not silently reopen the old budget"
    );
    assert_eq!(world.effects.count("close_conversation"), 5);
    let restart = exec_domain::sessions::service::SessionService::new(
        world.store.clone(),
        world.effects.clone(),
    );
    assert!(restart.run_stops_checked().unwrap());
    assert!(world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    assert_eq!(
        alerts(&world),
        1,
        "cleanup recovery preserves one historical alert"
    );
}
