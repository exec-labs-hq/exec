//! The report a lead gets when a terminal worker's process ends before it reported.

use super::terminal_test_support::{cand, custom_role, delegate_role};
use super::tests::{setup, NOW};

#[test]
fn a_worker_killed_before_reporting_tells_the_lead_how_it_ended_not_its_spinner() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    let wid = delegate_role(&h, &h.root_conv, "killed", "droid-role", "review", NOW);
    h.engine.tick(NOW + 1).unwrap();
    let screen = "error: disk full\n\u{289f}  Running\n\u{287f}  Running c";
    h.engine
        .on_terminal_exit(&wid, 1, Some(137), screen, NOW + 2)
        .unwrap();
    let text: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT text FROM orchestration_messages WHERE kind = 'result'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        text,
        "The agent exited with code 137 before it reported.\n\nerror: disk full"
    );
}
