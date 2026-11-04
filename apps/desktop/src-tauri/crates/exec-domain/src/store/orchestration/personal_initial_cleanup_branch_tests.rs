//! A previously accepted descendant Stop cannot strand the rest of a failed branch.
use super::{fail, fixture};
use crate::store::orchestration::message_fixture::NOW;
use crate::store::orchestration::send_fixture::conversation_of;
use crate::store::orchestration::{StopOperationCause, StopScope};

#[test]
fn personal_initial_cleanup_branch_captures_each_uncovered_descendant() {
    let s = fixture(true);
    s.exec(
        "UPDATE orchestration_workers SET role='orchestrator',planner=1 WHERE id=?1",
        [&s.a.id],
    );
    s.exec(
        "UPDATE orchestration_workers SET parent_worker_id=?1,path='/root/a/b' WHERE id=?2",
        [&s.a.id, &s.b.id],
    );
    let preview = s.store.stop_preview("user-1", &s.leaf.id).unwrap();
    let accepted = s
        .store
        .begin_stop_operation("user-1", &s.leaf.id, &preview.tree_version, NOW)
        .unwrap()
        .operation;
    assert!(fail(&s, &s.a.id, 1, &conversation_of(&s, &s.a), "user-1").unwrap());
    let pending = s.store.pending_stop_operations().unwrap();
    assert_eq!(
        pending
            .iter()
            .find(|op| op.operation_id == accepted.operation_id),
        Some(&accepted),
        "a committed stop and its immutable targets must stay unchanged"
    );
    let cleanup = pending
        .iter()
        .find(|op| op.target_worker_id == s.a.id)
        .unwrap();
    assert_eq!(
        (cleanup.scope, cleanup.cause),
        (StopScope::Branch, StopOperationCause::CoordinatorTerminal)
    );
    let mut actual: Vec<_> = cleanup
        .targets
        .iter()
        .map(|target| (target.worker_id.as_str(), target.generation))
        .collect();
    actual.sort();
    let mut expected = vec![(s.a.id.as_str(), 1), (s.b.id.as_str(), 1)];
    expected.sort();
    assert_eq!(
        actual, expected,
        "every uncovered process needs durable cleanup despite another descendant's Stop"
    );
    assert_eq!(cleanup.target_count, 2);
}
