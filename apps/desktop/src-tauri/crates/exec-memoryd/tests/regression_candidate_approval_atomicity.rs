//! A failed review update must never leave a memory transition behind.

use exec_memory_protocol::{
    Actor, CandidateOrigin, CandidateStatus, MemoryDraft, MemoryScopeKind, RawDraft, Via,
};
use exec_memoryd::db::queries_candidate::{approve_candidate, get_candidate, CandidateApproval};
use exec_memoryd::db::queries_memory::insert_memory;
use rusqlite::{params, Connection};

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn draft(title: &str, line: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: vec![line.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap()
}

fn row_count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn assert_rollback(relation: &str) {
    let mut conn = memory_v2::migrated_database();
    let target = if relation == "new" {
        None
    } else {
        Some(
            insert_memory(
                &mut conn,
                &draft("Target", "Existing detail."),
                &Actor::user(),
                Via::Ui,
                None,
            )
            .unwrap(),
        )
    };
    let candidate = memory_v2::seed_candidate(
        &conn,
        &draft("Candidate", "New detail."),
        CandidateOrigin::Scan,
        0.9,
    )
    .unwrap();
    conn.execute(
        "UPDATE memory_candidates SET relation = ?1, target_memory_id = ?2 WHERE id = ?3",
        params![
            relation,
            target.as_ref().map(|memory| &memory.id),
            candidate.id
        ],
    )
    .unwrap();
    let memory_count = row_count(&conn, "memories");
    let event_count = row_count(&conn, "memory_events");
    conn.execute_batch(
        "CREATE TRIGGER fail_candidate_approval BEFORE UPDATE OF status ON memory_candidates
         WHEN NEW.status = 'approved'
         BEGIN SELECT RAISE(FAIL, 'simulated review storage failure'); END;",
    )
    .unwrap();

    assert!(approve_candidate(&mut conn, &candidate.id, CandidateApproval::default()).is_err());

    assert_eq!(row_count(&conn, "memories"), memory_count);
    assert_eq!(row_count(&conn, "memory_events"), event_count);
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Pending
    );
    if let Some(target) = target {
        let after = exec_memoryd::db::queries_memory::get_memory(&conn, &target.id, None).unwrap();
        assert_eq!(after, target, "the target transition must be rolled back");
    }
}

#[test]
fn failed_new_approval_rolls_back_created_memory() {
    assert_rollback("new");
}

#[test]
fn failed_adds_detail_approval_rolls_back_extension() {
    assert_rollback("adds_detail");
}

#[test]
fn failed_replaces_approval_rolls_back_replacement() {
    assert_rollback("replaces");
}
