//! A project with an unknown, starting, closing or uncertain Canvas owner is never idle, so
//! `project_admission` can never evict it (contracts 12.4.2). New-port specification tests.
use crate::studio::commands::reserve_run;
use crate::studio::state::{Project, RunBinding, SessionSlot};
use crate::studio::test_project::project;

fn only(
    project: &Project,
) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, RunBinding>> {
    project.runs.lock().unwrap()
}

#[test]
fn a_project_with_a_blocking_canvas_run_is_not_idle_until_it_is_terminal_and_resolved() {
    let project = project(std::env::temp_dir(), 1);
    assert!(project.idle(), "no runs: idle");
    let reserved = reserve_run(&project).unwrap();
    assert!(!project.idle(), "a created run keeps the project");
    for phase in ["starting", "running", "ending", "undoing", "unknown"] {
        only(&project).get_mut(&reserved.run_id).unwrap().phase = phase.into();
        assert!(!project.idle(), "{phase} is not terminal");
    }
    only(&project).get_mut(&reserved.run_id).unwrap().phase = "completed".into();
    assert!(project.idle(), "terminal with no session: idle again");
    for slot in [
        SessionSlot::Starting,
        SessionSlot::Ready("s".into()),
        SessionSlot::Closing("s".into()),
        SessionSlot::Uncertain,
    ] {
        only(&project).get_mut(&reserved.run_id).unwrap().session = slot.clone();
        assert!(!project.idle(), "{slot:?} keeps the project retained");
    }
    for slot in [SessionSlot::None, SessionSlot::Closed] {
        only(&project).get_mut(&reserved.run_id).unwrap().session = slot;
        assert!(project.idle());
    }
}
