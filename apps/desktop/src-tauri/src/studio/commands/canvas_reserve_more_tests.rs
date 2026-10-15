//! Retained-mode, cleanup and session-lookup cases of the Canvas run reservation.

use super::tests::*;
use super::*;

#[test]
fn retained_mode_never_asks_for_the_epoch_and_works_in_any_phase() {
    let project = open();
    let run = running(&project);
    assign_session(
        &project,
        &project,
        &live(),
        &run,
        &SessionExpect::None,
        Recheck::Live,
        SessionSlot::Starting,
    )
    .unwrap();
    set_phase(&project, &run, "failed");
    assign_session(
        &project,
        &project,
        &never_called,
        &run,
        &SessionExpect::Starting,
        Recheck::Retained,
        SessionSlot::Closing("s".into()),
    )
    .unwrap();
    let binding = recheck_binding(
        &project,
        &project,
        &never_called,
        &run,
        &SessionExpect::Closing("s".into()),
        Recheck::Retained,
    )
    .unwrap();
    assert_eq!(binding.account_epoch, 1);
    project
        .runs
        .lock()
        .unwrap()
        .get_mut(&run)
        .unwrap()
        .account_epoch = 9;
    assert!(
        recheck_binding(
            &project,
            &project,
            &never_called,
            &run,
            &SessionExpect::Closing("s".into()),
            Recheck::Retained
        )
        .is_err(),
        "G1 compares the binding's own captured epoch with the project grant"
    );
}

#[test]
fn a_binding_minted_for_another_run_id_or_actor_fails_g1() {
    let project = open();
    let run = running(&project);
    project.runs.lock().unwrap().get_mut(&run).unwrap().actor = "person:test".into();
    let ok = live();
    assert!(recheck_binding(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::None,
        Recheck::Live
    )
    .is_err());
    assert!(
        find_session(&project, |slot| *slot == SessionSlot::None).is_none(),
        "find_session applies G1 too"
    );
}

#[test]
fn cleanup_events_move_unresolved_slots_and_ignore_everything_foreign() {
    let project = open();
    let run = running(&project);
    let ok = live();
    assign_session(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::None,
        Recheck::Live,
        SessionSlot::Starting,
    )
    .unwrap();
    for foreign in [
        CanvasHarnessCleanup {
            project_id: "cp_other".into(),
            ..cleanup(&run, "s1", "pending")
        },
        CanvasHarnessCleanup {
            thread_id: "thread-other".into(),
            ..cleanup(&run, "s1", "pending")
        },
        CanvasHarnessCleanup {
            account_epoch: 2,
            ..cleanup(&run, "s1", "pending")
        },
        cleanup("run-unknown", "s1", "pending"),
        cleanup(&run, "s1", "exploded"),
    ] {
        assert!(!apply_cleanup(&project, &foreign));
    }
    assert_eq!(session(&project, &run), SessionSlot::Starting);
    assert!(apply_cleanup(&project, &cleanup(&run, "s1", "pending")));
    assert_eq!(session(&project, &run), SessionSlot::Closing("s1".into()));
    assert!(
        !apply_cleanup(&project, &cleanup(&run, "s2", "retired")),
        "another session id does not retire this one"
    );
    assert!(apply_cleanup(&project, &cleanup(&run, "s1", "retired")));
    assert_eq!(session(&project, &run), SessionSlot::Closed);
    assert!(
        !apply_cleanup(&project, &cleanup(&run, "s1", "pending")),
        "Closed is final"
    );
}

#[test]
fn an_uncertain_or_ready_slot_learns_its_session_only_from_the_event() {
    let project = open();
    let run = running(&project);
    project.runs.lock().unwrap().get_mut(&run).unwrap().session = SessionSlot::Uncertain;
    assert!(apply_cleanup(
        &project,
        &cleanup(&run, "learned", "pending")
    ));
    assert_eq!(
        session(&project, &run),
        SessionSlot::Closing("learned".into())
    );
    project.runs.lock().unwrap().get_mut(&run).unwrap().session = SessionSlot::Ready("a".into());
    assert!(
        !apply_cleanup(&project, &cleanup(&run, "b", "pending")),
        "a Ready slot of another id is foreign"
    );
    project.runs.lock().unwrap().get_mut(&run).unwrap().session = SessionSlot::Uncertain;
    assert!(apply_cleanup(&project, &cleanup(&run, "x", "retired")));
    assert_eq!(session(&project, &run), SessionSlot::Closed);
}

#[test]
fn only_a_refusal_that_proves_nothing_was_created_is_definitive() {
    for code in [
        "unsupported_capability",
        "scoped_session_capacity",
        "canvas_session_active",
        "signed_out",
        "invalid_request",
        "workspace_unavailable",
        "busy",
        "resource_busy",
    ] {
        assert!(definitive_refusal(code), "{code}");
    }
    for code in [
        "canvas_start_timeout",
        "harness_request_timeout",
        "harness_request_failed",
        "engine_unavailable",
        "timeout",
        "cancelled",
        "harness_stopping",
        "unknown",
    ] {
        assert!(
            !definitive_refusal(code),
            "{code} may have created a session"
        );
    }
}

#[test]
fn an_unbegun_binding_is_discarded_but_a_binding_the_host_may_have_touched_is_kept() {
    let project = open();
    let created = reserve_run(&project).unwrap();
    discard_unbegun(&project, &created.run_id);
    assert!(project.runs.lock().unwrap().is_empty());
    let touched = reserve_run(&project).unwrap();
    set_phase(&project, &touched.run_id, "unknown");
    discard_unbegun(&project, &touched.run_id);
    assert!(
        project.runs.lock().unwrap().contains_key(&touched.run_id),
        "unknown keeps blocking"
    );
}

#[test]
fn find_session_selects_only_the_run_holding_that_exact_session() {
    let project = open();
    let run = running(&project);
    project.runs.lock().unwrap().get_mut(&run).unwrap().session = SessionSlot::Ready("s1".into());
    assert_eq!(
        find_session(&project, |slot| *slot == SessionSlot::Ready("s1".into()))
            .unwrap()
            .0,
        run
    );
    assert!(find_session(&project, |slot| *slot == SessionSlot::Ready("s2".into())).is_none());
}
