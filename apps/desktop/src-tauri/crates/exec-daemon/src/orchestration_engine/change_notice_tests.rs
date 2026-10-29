//! The Console only redraws a swarm when told something changed, so the engine must say so
//! at the moments a worker becomes visible: when it is running with its conversation.

use exec_domain::orchestration::service::DelegateRequest;

use super::terminal_test_support::{cand, custom_role, delegate_role};
use super::tests::{item, setup, NOW};

#[test]
fn a_worker_that_starts_running_is_announced_so_its_tab_can_open() {
    let h = setup();
    let req = DelegateRequest {
        items: vec![item("one", "auth"), item("two", "db")],
        window: Some(2),
    };
    h.service.delegate(&h.root_conv, &req, NOW).unwrap();
    let before = h.runtime.changed.lock().unwrap().len();
    let summary = h.engine.tick(NOW + 1).unwrap();
    assert_eq!(summary.bound, 2);
    let announced = h.runtime.changed.lock().unwrap()[before..].to_vec();
    assert_eq!(
        announced,
        [h.run_id.clone(), h.run_id.clone()],
        "one per worker"
    );
}

#[test]
fn a_tick_that_starts_nothing_announces_nothing() {
    let h = setup();
    let before = h.runtime.changed.lock().unwrap().len();
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(h.runtime.changed.lock().unwrap().len(), before);
}

#[test]
fn a_worker_that_ends_is_announced_so_its_row_can_settle() {
    let h = setup();
    let req = DelegateRequest {
        items: vec![item("one", "auth")],
        window: Some(1),
    };
    h.service.delegate(&h.root_conv, &req, NOW).unwrap();
    // The opening prompt cannot be delivered, so the worker ends as failed during the tick.
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    let before = h.runtime.changed.lock().unwrap().len();
    h.engine.tick(NOW + 1).unwrap();
    let announced = h.runtime.changed.lock().unwrap()[before..].to_vec();
    assert_eq!(announced, std::slice::from_ref(&h.run_id));
}

#[test]
fn a_terminal_worker_that_starts_running_is_announced_so_the_swarm_shows_it() {
    let h = setup();
    h.sources.custom_roles.lock().unwrap().push(custom_role(
        "droid-role",
        "use droid",
        vec![cand(0, "terminal", "droid")],
    ));
    delegate_role(&h, &h.root_conv, "term", "droid-role", "run droid", NOW);
    let before = h.runtime.changed.lock().unwrap().len();
    h.engine.tick(NOW + 1).unwrap();
    assert_eq!(h.terminal.spawned.lock().unwrap().len(), 1);
    let announced = h.runtime.changed.lock().unwrap()[before..].to_vec();
    assert_eq!(announced, std::slice::from_ref(&h.run_id));
}
