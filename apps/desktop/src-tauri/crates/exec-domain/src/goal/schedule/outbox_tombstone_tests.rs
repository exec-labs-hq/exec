use super::outbox_tests::{create_goal, fixture};
use crate::store::goals::GoalOrigin;

fn queued_payload(store: &crate::store::Store, goal_id: &str) -> serde_json::Value {
    let payload: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT payload FROM goal_projection_outbox
             WHERE target_kind='goal' AND target_id=?1",
            [goal_id],
            |row| row.get(0),
        )
        .unwrap();
    serde_json::from_str(&payload).unwrap()
}

#[test]
fn archiving_a_goal_queues_a_versioned_tombstone() {
    let store = fixture();
    let (goal_id, version) = create_goal(&store, "goal-archive", "org_1", GoalOrigin::Chat);

    store
        .archive_goal("user-1", &goal_id, version, 20)
        .expect("archive goal");

    let payload = queued_payload(&store, &goal_id);
    assert_eq!(payload["deleted"], true);
    assert_eq!(payload["version"], version + 1);
    assert!(payload.get("schedule").unwrap().is_null());
    assert!(payload.get("scheduleState").unwrap().is_null());
}

#[test]
fn deleting_a_repository_queues_goal_tombstones_before_hiding_it() {
    let store = fixture();
    let (goal_id, version) = create_goal(&store, "goal-delete", "org_1", GoalOrigin::Chat);

    store
        .soft_delete_repository("user-1", "repository-1")
        .expect("delete repository");

    let payload = queued_payload(&store, &goal_id);
    assert_eq!(payload["deleted"], true);
    assert_eq!(payload["version"], version + 1);
}
