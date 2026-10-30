use super::terminal_test_support::{cand, custom_role, delegate_role};
use super::tests::{setup, NOW};

/// Launches one terminal worker for a role with the given mutation capability and returns whether
/// the launch request told the terminal that the worker may change files.
fn launched_as_mutating(capability: &str) -> bool {
    let h = setup();
    let mut role = custom_role(
        "any_role",
        "do the task",
        vec![cand(0, "terminal", "terminal:curated:codex")],
    );
    role.mutation_capability = capability.into();
    h.sources.custom_roles.lock().unwrap().push(role);
    delegate_role(&h, &h.root_conv, "term_1", "any_role", "do it", NOW);
    h.engine.tick(NOW + 1).unwrap();
    let spawned = h.terminal.spawned.lock().unwrap();
    assert_eq!(spawned.len(), 1);
    spawned[0].mutating
}

#[test]
fn a_terminal_worker_whose_role_may_change_files_is_launched_as_one() {
    assert!(launched_as_mutating("mutating"));
}

#[test]
fn a_read_only_terminal_worker_is_not() {
    assert!(!launched_as_mutating("read_only"));
}
