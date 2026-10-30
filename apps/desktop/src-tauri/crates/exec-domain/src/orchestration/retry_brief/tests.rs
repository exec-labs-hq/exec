//! Tests for the retried worker opening message.

use super::*;
use crate::orchestration::role_snapshot::SnapshotCandidate;
use crate::orchestration::types::SwarmIsolation;
use crate::store::orchestration::MutationCapability;

#[test]
fn worker_snapshot_role_reads_frozen_snapshot_and_skill_body() {
    let swarm = crate::store::orchestration::message_fixture::swarm();
    assert!(swarm
        .store
        .worker_snapshot_role(&swarm.a.id)
        .unwrap()
        .is_none());

    let snapshot = RoleSnapshot {
        source: RoleSource::Adhoc,
        role_id: "adhoc_1234567890ab".into(),
        slug: "adhoc".into(),
        name: "Custom Verifier".into(),
        summary: "Verify slice".into(),
        instructions: "Check invariants.".into(),
        mutation: MutationCapability::ReadOnly,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        planner: false,
        can_delegate: false,
        skill_body: Some("Always run targeted tests.".into()),
        candidates: vec![SnapshotCandidate {
            position: 0,
            mode: "managed".into(),
            agent: "codex".into(),
            model: Some("gpt-5.4".into()),
            effort: Some("high".into()),
        }],
    };
    swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET role_snapshot_json = ?1 WHERE id = ?2",
            params![snapshot.canonical_json(), swarm.a.id],
        )
        .unwrap();

    let role = swarm
        .store
        .worker_snapshot_role(&swarm.a.id)
        .unwrap()
        .expect("frozen role");
    assert_eq!(role.name, "Custom Verifier");
    assert_eq!(
        role.instructions,
        "Check invariants.\n\nAlways run targeted tests."
    );
    assert_eq!(role.candidates.len(), 1);
    assert_eq!(role.candidates[0].harness_id, "codex");
}
