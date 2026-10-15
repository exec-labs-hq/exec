//! Owning specification tests for the Canvas run owner: pure over `Arc<Project>`, real structs, no stand-ins.
//! These are specification tests of NEW ports (they cannot fail before the ports exist), not
//! fail-before-fix proofs.
use std::cell::Cell;

use super::*;
use crate::studio::test_project::project;

pub(super) fn open() -> Arc<Project> {
    project(std::env::temp_dir(), 1)
}

pub(super) fn live() -> impl Fn(u64) -> Result<(), ServiceError> {
    |_| Ok(())
}

pub(super) fn never_called(_: u64) -> Result<(), ServiceError> {
    panic!("Retained mode must never ask for the current epoch");
}

pub(super) fn set_phase(project: &Project, run: &str, phase: &str) {
    project.runs.lock().unwrap().get_mut(run).unwrap().phase = phase.to_owned();
}

pub(super) fn session(project: &Project, run: &str) -> SessionSlot {
    project.runs.lock().unwrap()[run].session.clone()
}

pub(super) fn running(project: &Arc<Project>) -> String {
    let reserved = reserve_run(project).unwrap();
    set_phase(project, &reserved.run_id, "running");
    reserved.run_id
}

pub(super) fn cleanup(run: &str, session: &str, state: &str) -> CanvasHarnessCleanup {
    CanvasHarnessCleanup {
        thread_id: "thread-test".into(),
        project_id: "cp_test".into(),
        run_id: run.into(),
        session_id: session.into(),
        account_epoch: 1,
        state: state.into(),
    }
}

#[test]
fn reserve_mints_a_g1_binding_whose_agent_actor_is_never_the_person_grant_actor() {
    let project = open();
    let reserved = reserve_run(&project).unwrap();
    let runs = project.runs.lock().unwrap();
    let binding = &runs[&reserved.run_id];
    assert_eq!(binding.actor, format!("agent:{}", reserved.run_id));
    assert_ne!(
        binding.actor, project.grant.actor,
        "agent:<run> and person:<user> are different actors"
    );
    assert_eq!(
        (
            binding.project_id.as_str(),
            binding.thread_id.as_str(),
            binding.local_epoch,
            binding.account_epoch
        ),
        ("cp_test", "thread-test", 1, 1)
    );
    assert_eq!(
        (binding.phase.as_str(), &binding.session),
        ("created", &SessionSlot::None)
    );
    assert!(Arc::ptr_eq(&reserved.project, &project));
    assert_eq!(
        uuid::Uuid::parse_str(&reserved.run_id)
            .unwrap()
            .get_version_num(),
        4
    );
}

#[test]
fn one_blocking_binding_refuses_a_second_reservation_until_it_is_terminal_and_resolved() {
    let project = open();
    let first = reserve_run(&project).unwrap();
    assert_eq!(
        reserve_run(&project).err().unwrap().code,
        "busy",
        "a created run blocks"
    );
    for phase in ["starting", "running", "ending", "undoing", "unknown"] {
        set_phase(&project, &first.run_id, phase);
        assert!(reserve_run(&project).is_err(), "{phase} is not terminal");
    }
    set_phase(&project, &first.run_id, "failed");
    for unresolved in [
        SessionSlot::Starting,
        SessionSlot::Ready("s".into()),
        SessionSlot::Closing("s".into()),
        SessionSlot::Uncertain,
    ] {
        project
            .runs
            .lock()
            .unwrap()
            .get_mut(&first.run_id)
            .unwrap()
            .session = unresolved.clone();
        assert!(
            reserve_run(&project).is_err(),
            "{unresolved:?} keeps the owner occupied"
        );
    }
    project
        .runs
        .lock()
        .unwrap()
        .get_mut(&first.run_id)
        .unwrap()
        .session = SessionSlot::Closed;
    assert!(
        reserve_run(&project).is_ok(),
        "terminal and Closed no longer blocks"
    );
}

#[test]
fn at_capacity_only_terminal_resolved_bindings_are_pruned_and_unresolved_ones_are_never_evicted() {
    let project = open();
    for _ in 0..128 {
        let reserved = reserve_run(&project).unwrap();
        set_phase(&project, &reserved.run_id, "completed");
    }
    assert_eq!(project.runs.lock().unwrap().len(), 128);
    let next =
        reserve_run(&project).expect("terminal bindings with no session are pruned to make room");
    assert!(
        project.runs.lock().unwrap().len() < 128
            && project.runs.lock().unwrap().contains_key(&next.run_id)
    );
    let full = open();
    for _ in 0..127 {
        let reserved = reserve_run(&full).unwrap();
        set_phase(&full, &reserved.run_id, "completed");
    }
    let stuck = reserve_run(&full).unwrap();
    set_phase(&full, &stuck.run_id, "failed");
    full.runs
        .lock()
        .unwrap()
        .get_mut(&stuck.run_id)
        .unwrap()
        .session = SessionSlot::Uncertain;
    assert!(
        reserve_run(&full).is_err(),
        "an uncertain owner blocks even at capacity"
    );
    assert!(
        full.runs.lock().unwrap().contains_key(&stuck.run_id),
        "and is never pruned"
    );
}

#[test]
fn the_first_assignment_is_only_none_to_starting_and_a_refusal_mutates_nothing() {
    let project = open();
    let run = running(&project);
    let ok = live();
    let bad = assign_session(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::Starting,
        Recheck::Live,
        SessionSlot::Ready("s".into()),
    );
    assert!(bad.is_err() && session(&project, &run) == SessionSlot::None);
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
    assert_eq!(session(&project, &run), SessionSlot::Starting);
    let again = assign_session(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::None,
        Recheck::Live,
        SessionSlot::Starting,
    );
    assert!(again.is_err(), "None is no longer the slot");
    assign_session(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::Starting,
        Recheck::Live,
        SessionSlot::Ready("s1".into()),
    )
    .unwrap();
    assert!(assign_session(
        &project,
        &project,
        &ok,
        &run,
        &SessionExpect::Ready("other".into()),
        Recheck::Retained,
        SessionSlot::Closing("other".into())
    )
    .is_err());
    assert_eq!(session(&project, &run), SessionSlot::Ready("s1".into()));
}

#[test]
fn live_mode_needs_a_running_run_the_same_arc_and_the_epoch_callback_runs_outside_the_runs_lock() {
    let project = open();
    let reserved = reserve_run(&project).unwrap();
    let ok = live();
    let created = assign_session(
        &project,
        &project,
        &ok,
        &reserved.run_id,
        &SessionExpect::None,
        Recheck::Live,
        SessionSlot::Starting,
    );
    assert!(
        created.is_err(),
        "phase created is not running: Live refuses"
    );
    set_phase(&project, &reserved.run_id, "running");
    let foreign = open();
    assert!(
        recheck_binding(
            &project,
            &foreign,
            &ok,
            &reserved.run_id,
            &SessionExpect::None,
            Recheck::Live
        )
        .is_err(),
        "a different Arc is refused"
    );
    let observed = Cell::new(false);
    let probe = |epoch: u64| -> Result<(), ServiceError> {
        observed.set(project.runs.try_lock().is_ok());
        assert_eq!(epoch, 1);
        Ok(())
    };
    recheck_binding(
        &project,
        &project,
        &probe,
        &reserved.run_id,
        &SessionExpect::None,
        Recheck::Live,
    )
    .unwrap();
    assert!(
        observed.get(),
        "require_epoch ran with project.runs NOT held"
    );
    let dead = |_: u64| -> Result<(), ServiceError> {
        Err(ServiceError::new(
            "unavailable",
            "The canvas is unavailable.",
            true,
        ))
    };
    assert!(recheck_binding(
        &project,
        &project,
        &dead,
        &reserved.run_id,
        &SessionExpect::None,
        Recheck::Live
    )
    .is_err());
}
