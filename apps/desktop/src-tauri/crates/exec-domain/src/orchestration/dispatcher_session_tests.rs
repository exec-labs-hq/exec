use super::dispatcher::next;
use super::dispatcher_fixture::*;

#[test]
fn host_session_room_holds_managed_rows_but_never_terminal_ones() {
    let mut managed = row("m", "/root/a");
    managed.needs_session = true;
    let mut second = row("n", "/root/b");
    second.needs_session = true;
    let terminal = row("t", "/root/c");
    let mut cap = capacity();
    cap.session_free = 1;
    let started_now = started(&next(&snapshot(vec![managed, second, terminal]), &cap)).len();
    assert_eq!(started_now, 2, "one managed row and the terminal row start");
    cap.session_free = 0;
    let mut waiting = row("w", "/root/a");
    waiting.needs_session = true;
    let terminal = row("t", "/root/c");
    assert_eq!(
        started(&next(&snapshot(vec![waiting, terminal]), &cap)),
        ["t"]
    );
}

fn managed_coordinator(queue_id: &str, parent: &str) -> super::dispatcher::QueuedRow {
    let mut lead = row(queue_id, parent);
    lead.coordinator = true;
    lead.needs_session = true;
    lead
}

#[test]
fn a_managed_coordinator_needs_room_for_the_chain_it_may_still_delegate_through() {
    // (parent path, sessions the coordinator needs): depth 1 needs 4, 2 needs 3, 3 needs 2, 4 needs 1.
    for (parent, need) in [
        ("/root", 4),
        ("/root/a", 3),
        ("/root/a/b", 2),
        ("/root/a/b/c", 1),
    ] {
        let mut cap = capacity();
        cap.session_free = need - 1;
        assert!(
            started(&next(
                &snapshot(vec![managed_coordinator("lead", parent)]),
                &cap
            ))
            .is_empty(),
            "{parent}: {need} needed, {} free",
            need - 1
        );
        cap.session_free = need;
        assert_eq!(
            started(&next(
                &snapshot(vec![managed_coordinator("lead", parent)]),
                &cap
            )),
            ["lead"],
            "{parent}: {need} free is enough"
        );
    }
}

#[test]
fn the_last_session_still_goes_to_a_leaf_or_a_wake() {
    let mut leaf = row("leaf", "/root");
    leaf.needs_session = true;
    let mut wake = managed_coordinator("wake", "/root");
    wake.wake = true;
    let mut cap = capacity();
    cap.session_free = 1;
    assert_eq!(started(&next(&snapshot(vec![leaf]), &cap)), ["leaf"]);
    assert_eq!(started(&next(&snapshot(vec![wake]), &cap)), ["wake"]);
}

#[test]
fn terminal_coordinators_ignore_the_host_session_reserve() {
    let mut lead = managed_coordinator("lead", "/root");
    lead.needs_session = false;
    let mut cap = capacity();
    cap.session_free = 0;
    assert_eq!(started(&next(&snapshot(vec![lead]), &cap)), ["lead"]);
}

#[test]
fn a_managed_coordinator_with_an_invalid_path_does_not_bypass_headroom() {
    let mut lead = managed_coordinator("lead", "/root");
    lead.path = "/root/invalid-name".into();
    assert!(started(&next(&snapshot(vec![lead]), &capacity())).is_empty());
}
