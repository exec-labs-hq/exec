use rusqlite::params;

use super::super::message_fixture::{swarm, Swarm, NOW};
use super::*;

fn refused(swarm: &Swarm, worker_id: &str) -> bool {
    ensure_open(&swarm.store.lock_connection().unwrap(), worker_id).is_err()
}

#[test]
fn a_fresh_tree_admits_everywhere() {
    let swarm = swarm();
    for id in [&swarm.root.id, &swarm.a.id, &swarm.leaf.id] {
        assert!(!refused(&swarm, id));
    }
}

#[test]
fn closing_one_parent_closes_it_and_everything_below_but_not_its_sibling() {
    let swarm = swarm();
    close(&swarm.store.lock_connection().unwrap(), &swarm.a.id, NOW).unwrap();

    assert!(refused(&swarm, &swarm.a.id), "the closed parent itself");
    assert!(refused(&swarm, &swarm.leaf.id), "below a closed parent");
    assert!(!refused(&swarm, &swarm.b.id), "a sibling's gate is its own");
    assert!(
        !refused(&swarm, &swarm.root.id),
        "closing a child does not close its parent"
    );
    let error = ensure_open(&swarm.store.lock_connection().unwrap(), &swarm.a.id).unwrap_err();
    assert_eq!((error.code, error.retryable), ("parent_closed", false));
}

#[test]
fn a_settled_or_closed_run_admits_no_one() {
    let swarm = swarm();
    swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET children_closed_at_ms = ?2 WHERE id = ?1",
            params![swarm.run_id, NOW],
        )
        .unwrap();
    assert!(refused(&swarm, &swarm.b.id));
}

#[test]
fn closing_twice_keeps_the_first_time() {
    let swarm = swarm();
    let connection = swarm.store.lock_connection().unwrap();
    close(&connection, &swarm.a.id, NOW).unwrap();
    close(&connection, &swarm.a.id, NOW + 5).unwrap();
    let at: i64 = connection
        .query_row(
            "SELECT children_closed_at_ms FROM orchestration_workers WHERE id = ?1",
            params![swarm.a.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(at, NOW);
}

#[test]
fn outstanding_counts_the_subtree_only() {
    let swarm = swarm();
    {
        let connection = swarm.store.lock_connection().unwrap();
        for id in [&swarm.leaf.id, &swarm.b.id] {
            connection
                .execute(
                    "INSERT INTO orchestration_worker_attempts(
                       worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
                     VALUES(?1,1,0,'managed','codex','running',0)",
                    params![id],
                )
                .unwrap();
        }
    }
    let connection = swarm.store.lock_connection().unwrap();
    let under = |path: &str| outstanding(&connection, &swarm.run_id, path).unwrap();
    assert_eq!(under("/root/a").live, 1, "only the leaf is below a");
    assert_eq!(under("/root").live, 2);
    assert!(under("/root/b").is_idle(), "b itself is not below b");
    assert!(under("/root/a/leaf").is_idle());
}
