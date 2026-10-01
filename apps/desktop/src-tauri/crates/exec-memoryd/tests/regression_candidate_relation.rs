//! Candidate approval must apply its reviewed relation instead of always creating a memory.

use exec_memory_protocol::{
    errors::MemoryProtocolError, Actor, CandidateOrigin, CandidateStatus, MemoryScopeKind,
    RawDraft, Via,
};
use exec_memoryd::db::queries_candidate::{approve_candidate, get_candidate, CandidateApproval};
use exec_memoryd::db::queries_memory::{get_memory, insert_memory};
use rusqlite::params;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn draft(title: &str, line: &str) -> exec_memory_protocol::MemoryDraft {
    exec_memory_protocol::MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: vec![line.into()],
        labels: vec!["workflow".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}

#[test]
fn approving_an_adds_detail_candidate_extends_its_target() {
    let mut conn = memory_v2::migrated_database();
    let target = insert_memory(
        &mut conn,
        &draft("Run checks", "Run typecheck before committing."),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    let candidate = memory_v2::seed_candidate(
        &conn,
        &draft("Run checks", "Run focused tests after typecheck."),
        CandidateOrigin::Scan,
        0.9,
    )
    .unwrap();
    conn.execute(
        "UPDATE memory_candidates SET relation = 'adds_detail', target_memory_id = ?1 WHERE id = ?2",
        params![target.id, candidate.id],
    )
    .unwrap();

    let approved =
        approve_candidate(&mut conn, &candidate.id, CandidateApproval::default()).unwrap();

    assert_eq!(approved.id, target.id);
    let current = get_memory(&conn, &target.id, None).unwrap();
    assert_eq!(
        current.body,
        "Run typecheck before committing.\nRun focused tests after typecheck."
    );
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM memories", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Approved
    );
}

#[test]
fn approving_against_an_archived_target_requires_restoration() {
    let mut conn = memory_v2::migrated_database();
    let target = insert_memory(
        &mut conn,
        &draft("Old workflow", "Use the old workflow."),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    conn.execute(
        "UPDATE memories SET status = 'archived' WHERE id = ?1",
        params![target.id],
    )
    .unwrap();
    let candidate = memory_v2::seed_candidate(
        &conn,
        &draft("New workflow", "Use the replacement workflow."),
        CandidateOrigin::Scan,
        0.9,
    )
    .unwrap();
    conn.execute(
        "UPDATE memory_candidates SET relation = 'replaces', target_memory_id = ?1 WHERE id = ?2",
        params![target.id, candidate.id],
    )
    .unwrap();

    let error =
        approve_candidate(&mut conn, &candidate.id, CandidateApproval::default()).unwrap_err();

    assert!(
        matches!(error, MemoryProtocolError::InvalidRequest(message) if message.contains("Restore the target memory"))
    );
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Pending
    );
}

#[test]
fn possible_duplicate_requires_and_records_a_persons_resolution() {
    let mut conn = memory_v2::migrated_database();
    let target = insert_memory(
        &mut conn,
        &draft("Existing guidance", "Keep the current guidance."),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    let candidate = memory_v2::seed_candidate(
        &conn,
        &draft("Separate guidance", "Keep this as a separate memory."),
        CandidateOrigin::Scan,
        0.9,
    )
    .unwrap();
    conn.execute(
        "UPDATE memory_candidates
         SET relation = 'possible_duplicate', target_memory_id = ?1
         WHERE id = ?2",
        params![target.id, candidate.id],
    )
    .unwrap();

    assert!(approve_candidate(&mut conn, &candidate.id, CandidateApproval::default()).is_err());

    let created = approve_candidate(
        &mut conn,
        &candidate.id,
        CandidateApproval {
            relation: Some(exec_memory_protocol::CandidateRelation::New),
            ..Default::default()
        },
    )
    .unwrap();

    assert_ne!(created.id, target.id);
    let resolved = get_candidate(&conn, &candidate.id).unwrap();
    assert_eq!(
        resolved.relation,
        Some(exec_memory_protocol::CandidateRelation::New)
    );
    assert_eq!(resolved.target_memory_id, None);
}
