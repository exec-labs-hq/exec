use super::super::message_fixture::{swarm, Swarm, NOW};
use super::*;

const KEY: &str = "thread-1";

fn with<T>(swarm: &Swarm, work: impl FnOnce(&Connection) -> T) -> T {
    work(&swarm.store.lock_connection().unwrap())
}

#[test]
fn a_worker_holds_the_lease_until_it_is_released() {
    let swarm = swarm();
    with(&swarm, |c| {
        let fence = acquire_lease(c, KEY, &swarm.a.id, 1, NOW).unwrap();
        let held = holder(c, KEY, NOW + 1).unwrap().unwrap();
        assert_eq!(
            (held.path.as_str(), held.kind, held.fence),
            ("/root/a", LeaseKind::Worker, fence)
        );
        assert_eq!(held.expires_at_ms, None, "a worker's lease has no expiry");
        assert!(holder(c, KEY, NOW + 10 * 365 * 24 * 3_600_000)
            .unwrap()
            .is_some());
        assert_eq!(release(c, KEY, &swarm.a.id, NOW).unwrap(), None);
        assert!(!lease_held(c, KEY).unwrap());
    });
}

#[test]
fn the_fence_only_rises_across_holders() {
    let swarm = swarm();
    with(&swarm, |c| {
        let first = acquire_lease(c, KEY, &swarm.a.id, 1, NOW).unwrap();
        release(c, KEY, &swarm.a.id, NOW).unwrap();
        let second = acquire_lease(c, KEY, &swarm.b.id, 1, NOW).unwrap();
        assert!(second > first);
        assert!(
            acquire_lease(c, KEY, &swarm.a.id, 1, NOW).is_err(),
            "one holder per worktree"
        );
    });
}

#[test]
fn a_second_taker_is_refused_with_the_holder_and_never_queued() {
    let swarm = swarm();
    with(&swarm, |c| {
        acquire_lease(c, KEY, &swarm.a.id, 1, NOW).unwrap();
        let Err(Held(holder)) = acquire_as_parent(c, KEY, &swarm.root.id, 1, NOW + 1).unwrap()
        else {
            panic!("the lease is held");
        };
        assert_eq!(
            (holder.path.as_str(), holder.worktree_key.as_str()),
            ("/root/a", KEY)
        );
        assert_eq!(holder.acquired_at_ms, NOW);
    });
}

#[test]
fn a_chat_lease_is_renewed_in_place_and_lapses_after_ten_minutes() {
    let swarm = swarm();
    with(&swarm, |c| {
        let Ok(first) = acquire_as_parent(c, KEY, &swarm.root.id, 1, NOW).unwrap() else {
            panic!("free");
        };
        assert_eq!(first.kind, LeaseKind::Parent);
        assert_eq!(first.expires_at_ms, Some(NOW + PARENT_LEASE_MS));

        let Ok(renewed) = acquire_as_parent(c, KEY, &swarm.root.id, 1, NOW + 60_000).unwrap()
        else {
            panic!("own lease");
        };
        assert_eq!(renewed.fence, first.fence, "a renewal is not a new acquire");
        assert_eq!(renewed.expires_at_ms, Some(NOW + 60_000 + PARENT_LEASE_MS));

        let later = NOW + 60_000 + PARENT_LEASE_MS;
        assert_eq!(
            holder(c, KEY, later).unwrap(),
            None,
            "lapsed leases are not holders"
        );
        let Ok(taken) = acquire_as_parent(c, KEY, &swarm.a.id, 1, later).unwrap() else {
            panic!("a lapsed lease frees the worktree");
        };
        assert!(taken.fence > first.fence);
        assert_eq!(taken.path, "/root/a");
    });
}

#[test]
fn a_release_by_a_non_holder_changes_nothing_and_names_the_real_holder() {
    let swarm = swarm();
    with(&swarm, |c| {
        acquire_lease(c, KEY, &swarm.a.id, 1, NOW).unwrap();
        let still = release(c, KEY, &swarm.b.id, NOW).unwrap().unwrap();
        assert_eq!(still.path, "/root/a");
    });
}

#[test]
fn ending_a_turn_frees_only_the_chat_leases_of_that_worker() {
    let swarm = swarm();
    with(&swarm, |c| {
        acquire_as_parent(c, KEY, &swarm.a.id, 1, NOW)
            .unwrap()
            .unwrap();
        acquire_lease(c, "wt_b", &swarm.a.id, 1, NOW).unwrap();
        assert_eq!(release_parent_leases(c, &swarm.a.id).unwrap(), 1);
        assert!(!lease_held(c, KEY).unwrap());
        assert!(
            lease_held(c, "wt_b").unwrap(),
            "a worker's own lease ends with its processes"
        );
    });
}

#[test]
fn purging_removes_only_lapsed_leases() {
    let swarm = swarm();
    with(&swarm, |c| {
        acquire_as_parent(c, KEY, &swarm.root.id, 1, NOW)
            .unwrap()
            .unwrap();
        acquire_lease(c, "wt_a", &swarm.a.id, 1, NOW).unwrap();
        purge_lapsed(c, NOW + PARENT_LEASE_MS - 1).unwrap();
        assert!(lease_held(c, KEY).unwrap());
        purge_lapsed(c, NOW + PARENT_LEASE_MS).unwrap();
        assert!(!lease_held(c, KEY).unwrap());
        assert!(lease_held(c, "wt_a").unwrap());
    });
}

#[test]
fn acquiring_an_admitted_workers_lease_does_not_give_it_a_parent_expiry() {
    let swarm = swarm();
    with(&swarm, |c| {
        acquire_lease(c, KEY, &swarm.a.id, 1, NOW).unwrap();
        let original = holder(c, KEY, NOW).unwrap().unwrap();
        let acquired = acquire_as_parent(c, KEY, &swarm.a.id, 1, NOW + 1)
            .unwrap()
            .unwrap();
        assert_eq!(acquired, original, "a live worker lease is unchanged");
        let later = NOW + PARENT_LEASE_MS + 2;
        purge_lapsed(c, later).unwrap();
        assert!(
            acquire_as_parent(c, KEY, &swarm.b.id, 1, later)
                .unwrap()
                .is_err(),
            "a second writer still cannot acquire"
        );
        assert_eq!(holder(c, KEY, later).unwrap(), Some(original));
    });
}
