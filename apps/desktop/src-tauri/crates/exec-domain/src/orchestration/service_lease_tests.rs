//! The chat's write lease: taken, held by someone else, handed over, and released.

use super::service_delegate_fixture::{delegation, writer, Delegation, ROOT_CONVERSATION};
use crate::store::orchestration::{LeaseAction, LeaseState};

const NOW: i64 = 1_700_000_000_000;

fn lease(
    d: &Delegation,
    conversation: &str,
    action: LeaseAction,
) -> Result<LeaseState, super::refusal::ServiceRefusal> {
    d.service.lease(conversation, action, NOW)
}

#[test]
fn the_chat_takes_renews_reads_and_gives_up_its_lease() {
    let d = delegation();
    let taken = lease(&d, ROOT_CONVERSATION, LeaseAction::Acquire).unwrap();
    assert!(taken.mine);
    assert_eq!(taken.worktree_key, "thread-1");
    let holder = taken.holder.unwrap();
    assert_eq!(holder.path, "/root");
    assert_eq!(holder.expires_at_ms, Some(NOW + 10 * 60 * 1000));

    let status = lease(&d, ROOT_CONVERSATION, LeaseAction::Status).unwrap();
    assert!(status.mine && status.holder.is_some());
    let released = lease(&d, ROOT_CONVERSATION, LeaseAction::Release).unwrap();
    assert!(!released.mine && released.holder.is_none());
}

#[test]
fn a_held_lease_is_refused_with_its_holder_and_a_release_by_another_changes_nothing() {
    let d = delegation();
    d.start(vec![writer("w1")]);
    let refusal = lease(&d, ROOT_CONVERSATION, LeaseAction::Acquire).unwrap_err();
    assert_eq!((refusal.code, refusal.retryable), ("lease_held", true));
    assert_eq!(refusal.details["holderPath"], "/root/w1");
    assert_eq!(refusal.details["worktreeKey"], "thread-1");

    let released = lease(&d, ROOT_CONVERSATION, LeaseAction::Release).unwrap();
    assert!(!released.mine);
    assert_eq!(released.holder.unwrap().path, "/root/w1");
}

#[test]
fn a_chat_that_delegates_a_writer_hands_its_pen_over() {
    let d = delegation();
    lease(&d, ROOT_CONVERSATION, LeaseAction::Acquire).unwrap();
    let reply = d.delegate(vec![writer("w1")]).unwrap();
    assert!(reply.lease_released);
    assert_eq!(
        reply.receipts[0].state,
        super::delegate::ReceiptState::Starting
    );
    assert_eq!(
        lease(&d, ROOT_CONVERSATION, LeaseAction::Acquire)
            .unwrap_err()
            .code,
        "lease_held",
        "it takes the pen back only when the writer is done"
    );
}

#[test]
fn releasing_the_chats_lease_starts_the_writer_that_waited_for_it() {
    let d = delegation();
    d.make_lead(&d.swarm.a.id);
    lease(&d, ROOT_CONVERSATION, LeaseAction::Acquire).unwrap();
    let reply = d
        .delegate_from("conv-worker-a", vec![writer("w1")], None)
        .unwrap();
    let waiting = &reply.receipts[0];
    assert_eq!(waiting.state, super::delegate::ReceiptState::Queued);
    assert_eq!(waiting.reason_code.as_deref(), Some("writer_busy"));
    assert_eq!(waiting.waiting_on.as_deref(), Some("/root"));

    lease(&d, ROOT_CONVERSATION, LeaseAction::Release).unwrap();

    assert_eq!(
        d.count(&format!(
            "SELECT COUNT(*) FROM orchestration_workers WHERE id = '{}'",
            waiting.worker_id
        )),
        1
    );
    assert_eq!(
        d.text("SELECT holder_worker_id FROM worktree_write_leases"),
        waiting.worker_id
    );
}
