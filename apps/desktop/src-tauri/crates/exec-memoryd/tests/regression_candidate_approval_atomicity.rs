//! Published review transitions finish their runtime effects exactly once after a failure.

use exec_memory_protocol::{Actor, CandidateStatus, MemoryDraft, MemoryScopeKind, RawDraft, Via};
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

fn assert_recovery(relation: &str) {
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
    let candidate =
        memory_v2::seed_candidate(&conn, &draft("Candidate", "New detail."), 0.9).unwrap();
    conn.execute(
        "UPDATE memory_candidates SET relation = ?1, target_memory_id = ?2 WHERE id = ?3",
        params![
            relation,
            target.as_ref().map(|memory| &memory.id),
            candidate.id
        ],
    )
    .unwrap();
    let initial_receipts = row_count(&conn, "memory_operation_receipts");
    conn.execute_batch(
        "CREATE TRIGGER fail_candidate_approval BEFORE UPDATE OF status ON memory_candidates
         WHEN NEW.status = 'approved'
         BEGIN SELECT RAISE(FAIL, 'simulated review storage failure'); END;",
    )
    .unwrap();

    let approval = CandidateApproval {
        read_ref: target.as_ref().and_then(|m| m.read_ref.as_ref()),
        ..Default::default()
    };
    assert!(approve_candidate(&mut conn, &candidate.id, approval).is_err());
    assert_eq!(
        row_count(&conn, "memory_operation_receipts"),
        initial_receipts
    );
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Pending
    );
    assert_eq!(row_count(&conn, "memory_audit_events"), 0);
    conn.execute_batch("DROP TRIGGER fail_candidate_approval")
        .unwrap();
    exec_memoryd::db::write_operations::recover_pending(&mut conn).unwrap();
    exec_memoryd::db::write_operations::recover_pending(&mut conn).unwrap();
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Approved
    );
    assert_eq!(
        row_count(&conn, "memory_operation_receipts"),
        initial_receipts + 1
    );
    assert_eq!(
        memory_v2::memory_count(&conn),
        if relation == "replaces" { 2 } else { 1 }
    );
    if let Some(target) = target {
        let after = exec_memoryd::db::queries_memory::get_memory(&conn, &target.id, None).unwrap();
        if relation == "adds_detail" {
            assert_eq!(after.body, "Existing detail.\nNew detail.");
            assert_eq!(after.revision, target.revision + 1);
        } else {
            assert_eq!(after.status, exec_memory_protocol::MemoryStatus::Superseded);
        }
    }
}

#[test]
fn failed_new_approval_recovers_created_memory_once() {
    assert_recovery("new");
}

#[test]
fn failed_adds_detail_approval_recovers_extension_once() {
    assert_recovery("adds_detail");
}

#[test]
fn failed_replaces_approval_recovers_replacement_once() {
    assert_recovery("replaces");
}
