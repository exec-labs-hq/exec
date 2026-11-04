//! S09: an unanswered personal question retains only its own native scope.
use super::message::MessageKind;
use super::personal_lifetime_fixture::{Fixture, NOW};
use crate::store::orchestration::send_fixture::outgoing;
use crate::store::orchestration::LeaseAction;

#[test]
fn personal_independence_25_hour_question_does_not_take_another_chats_budget_or_lease() {
    let fixture = Fixture::new();
    let a = fixture.chat("Waiting personal work");
    let b = fixture.chat("Independent personal work");
    assert_ne!(a.thread, b.thread);
    assert_ne!(a.run, b.run);
    let (worker_a, conversation_a) = fixture.start(&a, "waiting_writer", "implementer", NOW);
    let question = outgoing("parent", MessageKind::Question, "long-question");
    let sent = fixture
        .service
        .send(&conversation_a, &question, None, NOW + 1)
        .unwrap();
    assert!(!sent.settled);
    let question_id = &sent.delivered[0].message.message_id;
    let first = fixture
        .service
        .lease(&a.id, LeaseAction::Status, NOW + 2)
        .unwrap();
    assert_eq!(first.holder.as_ref().unwrap().worker_id, worker_a);
    let fence = first.holder.as_ref().unwrap().fence;
    let later = NOW + 25 * 3_600_000;
    let capacity = fixture.service.catalog(&b.id, later).unwrap().capacity;
    assert!(capacity.can_start_read_only && capacity.can_start_mutating);
    assert_eq!(
        (
            capacity.active_in_run,
            capacity.queue_depth,
            capacity.run_budget_left
        ),
        (0, 0, 1000)
    );
    assert!(capacity.write_lease_holder.is_none());
    let (worker_b, conversation_b) = fixture.start(&b, "independent_writer", "implementer", later);
    let held_b = fixture
        .service
        .lease(&b.id, LeaseAction::Status, later + 1)
        .unwrap();
    assert_eq!(held_b.holder.as_ref().unwrap().worker_id, worker_b);
    assert_eq!(
        (&first.worktree_key, &held_b.worktree_key),
        (&a.thread, &b.thread)
    );
    assert_ne!(first.worktree_key, held_b.worktree_key);
    fixture.finish(&worker_b, &conversation_b, "Independent result", later + 2);
    assert!(fixture
        .service
        .lease(&b.id, LeaseAction::Status, later + 3)
        .unwrap()
        .holder
        .is_none());
    let held_a = fixture
        .service
        .lease(&a.id, LeaseAction::Status, later + 3)
        .unwrap();
    assert_eq!(
        (
            held_a.holder.as_ref().unwrap().worker_id.as_str(),
            held_a.holder.as_ref().unwrap().fence
        ),
        (worker_a.as_str(), fence)
    );
    assert_eq!(fixture.count("SELECT COUNT(*) FROM orchestration_messages WHERE message_id=?1 AND kind='question' AND resolved_at_ms IS NULL",question_id),1);
    assert_eq!(fixture.count("SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=?1 AND state='running'",&worker_a),1);
    assert_eq!(
        fixture
            .service
            .catalog(&a.id, later + 3)
            .unwrap()
            .capacity
            .run_budget_left,
        999
    );
    assert_eq!(
        fixture
            .service
            .catalog(&b.id, later + 3)
            .unwrap()
            .capacity
            .run_budget_left,
        999
    );
    fixture.same_run(&a, later + 4);
    fixture.same_run(&b, later + 4);
    assert_eq!(
        fixture.count("SELECT COUNT(*) FROM runs WHERE user_id=?1", "user-1"),
        2
    );
    let db = fixture.store.lock_connection().unwrap();
    assert!(db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query([])
        .unwrap()
        .next()
        .unwrap()
        .is_none());
}
