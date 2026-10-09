//! An approval owns its pending candidate and must honor the actual target scope.

use exec_memory_protocol::{
    Actor, CandidateStatus, MemoryDraft, MemoryProtocolError, MemoryScopeKind, RawDraft, Via,
};
use exec_memoryd::db::{
    queries_candidate::{
        approve_candidate, dismiss_candidate, get_candidate, update_candidate, CandidateApproval,
    },
    queries_memory::{get_memory, insert_memory},
    write_operations::recover_pending,
};
use rusqlite::{params, Connection};

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn draft(line: &str, project: Option<&str>) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Reviewed guidance".into(),
        lines: vec![line.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: if project.is_some() {
            MemoryScopeKind::Project
        } else {
            MemoryScopeKind::UserGlobal
        },
        scope_id: project.map(str::to_string),
    })
    .unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn cross_project_approval(candidate_line: &str) {
    let mut conn = memory_v2::migrated_database();
    let a = memory_v2::project(&conn, "project-a");
    let b = memory_v2::project(&conn, "project-b");
    let target = insert_memory(
        &mut conn,
        &draft("Existing detail.", Some(&a.project_id)),
        &Actor::user(),
        Via::Ui,
        None,
    )
    .unwrap();
    let candidate =
        memory_v2::seed_candidate(&conn, &draft(candidate_line, Some(&a.project_id)), 0.9).unwrap();
    conn.execute(
        "UPDATE memory_candidates SET relation='adds_detail',target_memory_id=?1 WHERE id=?2",
        params![target.id, candidate.id],
    )
    .unwrap();
    let initial_operations = count(&conn, "memory_write_operations");

    let result = approve_candidate(
        &mut conn,
        &candidate.id,
        CandidateApproval {
            read_ref: target.read_ref.as_ref(),
            scope_kind: Some(MemoryScopeKind::Project),
            scope_id: Some(&b.project_id),
            ..Default::default()
        },
    );

    assert!(matches!(
        result,
        Err(MemoryProtocolError::InvalidRequest(_))
    ));
    let unchanged = get_memory(&conn, &target.id, Some(&a.project_id)).unwrap();
    assert_eq!(unchanged.body, target.body);
    assert_eq!(unchanged.revision, target.revision);
    assert_eq!(unchanged.confirmed_count, 0);
    assert_eq!(count(&conn, "memory_audit_events"), 0);
    assert_eq!(count(&conn, "memory_write_operations"), initial_operations);
    assert_eq!(
        get_candidate(&conn, &candidate.id).unwrap().status,
        CandidateStatus::Pending
    );
    assert!(exec_memoryd::db::note_access::all_records(
        &conn,
        Some(&b.project_id),
        Some(&b),
        false
    )
    .unwrap()
    .is_empty());
    let approved = approve_candidate(
        &mut conn,
        &candidate.id,
        CandidateApproval {
            read_ref: target.read_ref.as_ref(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(approved.scope_id.as_deref(), Some(a.project_id.as_str()));
    if candidate_line == target.body {
        assert_eq!(approved.revision, target.revision);
        assert_eq!(approved.confirmed_count, 1);
    } else {
        assert_eq!(approved.body, "Existing detail.\nNew detail.");
        assert_eq!(approved.revision, target.revision + 1);
    }
}

#[test]
fn extension_cannot_use_a_target_from_another_project() {
    cross_project_approval("New detail.");
}

#[test]
fn confirmation_cannot_use_a_target_from_another_project() {
    cross_project_approval("Existing detail.");
}

fn interrupted_approval() -> (memory_v2::TestDatabase, String) {
    let mut conn = memory_v2::migrated_database();
    let candidate =
        memory_v2::seed_candidate(&conn, &draft("Original detail.", None), 0.9).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_approval BEFORE UPDATE OF status ON memory_candidates
         WHEN NEW.status='approved'
         BEGIN SELECT RAISE(FAIL, 'simulated effects failure'); END;",
    )
    .unwrap();
    assert!(approve_candidate(
        &mut conn,
        &candidate.id,
        CandidateApproval {
            operation_id: Some("original-approval"),
            ..Default::default()
        }
    )
    .is_err());
    conn.execute_batch("DROP TRIGGER fail_approval").unwrap();
    assert_eq!(memory_v2::memory_count(&conn), 1);
    (conn, candidate.id)
}

fn rejects_mutation_while_owned(state: &str, mutation: &str) {
    let (mut conn, candidate) = interrupted_approval();
    if state == "conflict" {
        // The retained payload remains valid, as after a user restores conflicted bytes.
        conn.execute(
                "UPDATE memory_write_operations SET state='conflict' WHERE operation_id='original-approval'",
                [],
            )
            .unwrap();
    }
    let result = match mutation {
        "update" => update_candidate(
            &mut conn,
            &candidate,
            "Changed guidance",
            "Changed detail.",
            MemoryScopeKind::UserGlobal,
            None,
        )
        .map(|_| ()),
        "dismiss" => dismiss_candidate(&mut conn, &candidate),
        "approve" => approve_candidate(
            &mut conn,
            &candidate,
            CandidateApproval {
                operation_id: Some("competing-approval"),
                body: Some("Changed detail."),
                ..Default::default()
            },
        )
        .map(|_| ()),
        _ => unreachable!(),
    };
    assert!(
        matches!(result, Err(MemoryProtocolError::Conflict(_))),
        "{mutation} must respect {state} approval ownership: {result:?}"
    );
    let pending = get_candidate(&conn, &candidate).unwrap();
    assert_eq!(pending.status, CandidateStatus::Pending);
    assert_eq!(pending.body, "Original detail.");
    assert_eq!(memory_v2::memory_count(&conn), 1);
    assert_eq!(count(&conn, "memory_write_operations"), 1);
    assert_eq!(count(&conn, "memory_operation_receipts"), 0);

    let completed = approve_candidate(
        &mut conn,
        &candidate,
        CandidateApproval {
            operation_id: Some("original-approval"),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(completed.body, "Original detail.");
    let repeated = approve_candidate(
        &mut conn,
        &candidate,
        CandidateApproval {
            operation_id: Some("original-approval"),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(repeated.id, completed.id);
    recover_pending(&mut conn).unwrap();
    assert_eq!(
        get_candidate(&conn, &candidate).unwrap().status,
        CandidateStatus::Approved
    );
    assert_eq!(memory_v2::memory_count(&conn), 1);
    assert_eq!(count(&conn, "memory_operation_receipts"), 1);
}

#[test]
fn prepared_approval_fences_edits() {
    rejects_mutation_while_owned("prepared", "update");
}

#[test]
fn prepared_approval_fences_dismissal() {
    rejects_mutation_while_owned("prepared", "dismiss");
}

#[test]
fn prepared_approval_fences_competing_approval() {
    rejects_mutation_while_owned("prepared", "approve");
}

#[test]
fn conflicted_approval_fences_edits() {
    rejects_mutation_while_owned("conflict", "update");
}

#[test]
fn conflicted_approval_fences_dismissal() {
    rejects_mutation_while_owned("conflict", "dismiss");
}

#[test]
fn conflicted_approval_fences_competing_approval() {
    rejects_mutation_while_owned("conflict", "approve");
}
