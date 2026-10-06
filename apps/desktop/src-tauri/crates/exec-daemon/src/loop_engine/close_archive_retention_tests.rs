//! User archive and restore cannot erase pending native cleanup evidence.
use super::close_failed_tests::{achieved, alerts};
use super::test_support::NOW;
use exec_domain::loops::failure::{PauseCode, PauseFacts};

#[test]
fn archive_and_restore_keep_the_spent_budget_and_first_cleanup_fact() {
    for restore in [false, true] {
        let world = achieved();
        world.store.lock_connection().unwrap().execute(
            "UPDATE runs SET pause_code='blocked',pause_summary='Original question' WHERE id='run-1'", [],
        ).unwrap();
        for _ in 0..5 {
            assert!(world.sessions.run_stops_checked().is_err());
        }
        for _ in 0..250 {
            world
                .store
                .pause_pursuit(
                    "user-1",
                    "run-1",
                    PauseCode::AgentError,
                    &PauseFacts::default(),
                    None,
                    NOW,
                )
                .unwrap();
        }
        let thread = world.run_text("run-1", "thread_id");
        if restore {
            world.store.lock_connection().unwrap().execute(
                "UPDATE threads SET state='archived',archive_commit='snapshot',archived_at=2,worktree_path='/tmp/restored-cleanup' WHERE id=?1", [&thread],
            ).unwrap();
            world
                .store
                .restore_archived_thread("user-1", &thread, "snapshot", "/tmp/restored-cleanup")
                .unwrap();
        } else {
            world
                .store
                .mark_thread_archiving("user-1", &thread)
                .unwrap();
            world
                .store
                .finish_thread_archive("user-1", &thread, "snapshot", 2)
                .unwrap();
        }
        assert!(world.sessions.run_stops_checked().is_err());
        assert_eq!(
            world.effects.count("close_conversation"),
            5,
            "archive restore={restore} must not reopen IO"
        );
        assert_eq!(alerts(&world), 1);
        let counts: (i64,i64,i64)=world.store.lock_connection().unwrap().query_row(
            "SELECT COUNT(*),SUM(kind='private_close_budget'),SUM(kind='note' AND code='close_failed') FROM loop_run_events WHERE run_id='run-1'", [], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
        ).unwrap();
        assert_eq!(counts, (200, 1, 1));
        assert!(world
            .store
            .start_request("loop-run:run-1:1")
            .unwrap()
            .unwrap()
            .closed_at_ms
            .is_none());
    }
}
