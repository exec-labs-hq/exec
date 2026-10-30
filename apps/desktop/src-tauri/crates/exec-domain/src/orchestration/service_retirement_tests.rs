//! Retire terminal Run candidates without deleting a still-leased worktree.

use super::message::MessageKind;
use super::service::Ending;
use super::service_delegate_fixture::{delegation, racer, Delegation};
use crate::store::orchestration::message_fixture::NOW;

fn candidate(d: &Delegation, name: &str, stopped: bool) -> String {
    let id = d.start(vec![racer(name)]).remove(0);
    d.seed(&id);
    d.say(
        &id,
        "parent",
        MessageKind::Result,
        name,
        Some(&"c".repeat(40)),
    )
    .unwrap();
    d.finalize(
        &id,
        if stopped {
            Ending::Stopped("promotion")
        } else {
            Ending::Reported
        },
    )
    .unwrap();
    id
}

#[test]
fn a_live_run_keeps_candidates_even_when_a_nested_lead_is_terminal() {
    let d = delegation();
    candidate(&d, "completed", false);
    candidate(&d, "stopped", true);
    d.make_lead(&d.swarm.a.id);
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET state = 'completed' WHERE id = ?1",
            [&d.swarm.a.id],
        )
        .unwrap();
    assert!(d
        .swarm
        .store
        .orchestration_runs_to_reap()
        .unwrap()
        .is_empty());
    assert_eq!(d.service.reap_worktrees(NOW + 20).unwrap(), 0);
    assert!(d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
}

#[test]
fn a_settled_run_reaps_successful_and_result_bearing_stopped_candidates() {
    let d = delegation();
    candidate(&d, "completed", false);
    candidate(&d, "stopped", true);
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase = 'settled', outcome = 'succeeded' WHERE id = ?1",
            [&d.swarm.run_id],
        )
        .unwrap();
    assert!(d
        .swarm
        .store
        .orchestration_runs_to_reap()
        .unwrap()
        .contains(&d.swarm.run_id));
    assert_eq!(d.service.reap_worktrees(NOW + 20).unwrap(), 2);
    assert!(!d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
}

#[test]
fn an_actual_terminal_root_retires_candidates_before_run_phase_catches_up() {
    let d = delegation();
    candidate(&d, "completed", false);
    candidate(&d, "stopped", true);
    d.swarm
        .store
        .settle_worker_attempt(&d.swarm.root.id, 1, "succeeded", None, NOW + 20)
        .unwrap();
    assert_ne!(d.text("SELECT phase FROM runs"), "settled");
    assert_eq!(d.service.reap_worktrees(NOW + 30).unwrap(), 2);
}

#[test]
fn a_failed_worker_keeps_its_retained_lease_and_worktree_until_quiescent() {
    let d = delegation();
    let id = d.start(vec![racer("unknown")]).remove(0);
    d.seed(&id);
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET state = 'failed' WHERE id = ?1",
            [&id],
        )
        .unwrap();
    assert!(d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
    assert_eq!(d.service.reap_worktrees(NOW + 20).unwrap(), 0);
    assert_eq!(d.count("SELECT COUNT(*) FROM worktree_write_leases"), 1);
    assert!(d.fakes.worktrees.pruned.lock().unwrap().is_empty());
    d.swarm
        .store
        .settle_worker_attempt(&id, 1, "failed", Some("gone"), NOW + 30)
        .unwrap();
    assert_eq!(d.service.reap_worktrees(NOW + 40).unwrap(), 1);
}

#[test]
fn a_descendant_shared_writer_lease_protects_the_isolated_owners_worktree() {
    let d = delegation();
    let id = candidate(&d, "owner", false);
    let key = d.text(&format!(
        "SELECT child_worktree_id FROM orchestration_workers WHERE id = '{id}'"
    ));
    {
        let c = d.swarm.store.lock_connection().unwrap();
        c.execute(
            "UPDATE orchestration_workers SET parent_worker_id = ?1 WHERE id = ?2",
            [&id, &d.swarm.leaf.id],
        )
        .unwrap();
        crate::store::orchestration::acquire_lease(&c, &key, &d.swarm.leaf.id, 1, NOW + 10)
            .unwrap();
        c.execute(
            "UPDATE runs SET phase = 'settled', outcome = 'succeeded' WHERE id = ?1",
            [&d.swarm.run_id],
        )
        .unwrap();
    }
    assert_eq!(d.service.reap_worktrees(NOW + 20).unwrap(), 0);
    assert!(d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
    d.swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "DELETE FROM worktree_write_leases WHERE worktree_key = ?1",
            [&key],
        )
        .unwrap();
    assert_eq!(d.service.reap_worktrees(NOW + 30).unwrap(), 1);
}

#[test]
fn failed_removal_stays_in_startup_retention_until_targeted_cleanup_succeeds() {
    let d = delegation();
    let id = d.start(vec![racer("failed")]).remove(0);
    d.seed(&id);
    *d.fakes.worktrees.fail_prune.lock().unwrap() = true;
    assert_eq!(
        d.finalize(&id, Ending::Failed("provider_error"))
            .unwrap()
            .prune_failed,
        1
    );
    assert!(d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
    assert_eq!(d.service.reap_worktrees(NOW + 20).unwrap(), 0);
    *d.fakes.worktrees.fail_prune.lock().unwrap() = false;
    assert_eq!(d.service.reap_worktrees(NOW + 30).unwrap(), 1);
    assert!(!d
        .swarm
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&d.swarm.run_id));
}
