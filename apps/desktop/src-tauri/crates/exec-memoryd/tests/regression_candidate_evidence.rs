//! Suggested lessons show the session text they came from, not a placeholder.

use exec_memoryd::db::queries_evidence::{list_evidence, EvidenceOwner};
use exec_memoryd::db::queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event};
use rusqlite::params;

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

#[test]
fn candidate_evidence_resolves_the_referenced_session_event() {
    let mut conn = migrated_database();
    let project = memory_v2::project(&conn, "alpha");
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "antigravity",
        "conv-1",
        Some(&project.project_id),
        "hash",
        1_000,
        "full_auto",
        "t",
    )
    .unwrap();
    let event_id = insert_trajectory_event(
        &mut conn,
        &trajectory.id,
        "k1",
        "r1",
        1,
        1_001,
        "USER_INPUT",
        Some("user"),
        None,
        Some("<USER_REQUEST>Don't edit generated files; run the codegen script.</USER_REQUEST>"),
        None,
        "h1",
        false,
        true,
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('cand_1', 'project', ?1, 'Regenerate code', 'Run the codegen script.', 'pending', 'scan', 1.0, 'c', 0, 'new')",
        [&project.project_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_evidence (id, candidate_id, event_id, summary) VALUES ('ev_1', 'cand_1', ?1, 'Writer evidence')",
        params![event_id],
    )
    .unwrap();

    let evidence = list_evidence(&conn, EvidenceOwner::Candidate("cand_1")).unwrap();
    assert_eq!(evidence.len(), 1);
    let item = &evidence[0];
    assert_eq!(
        item.excerpt.as_deref(),
        Some("Don't edit generated files; run the codegen script.")
    );
    assert_eq!(item.trajectory_id.as_deref(), Some(trajectory.id.as_str()));
    assert_eq!(item.harness_id.as_deref(), Some("antigravity"));
    assert_eq!(item.role.as_deref(), Some("user"));
}
