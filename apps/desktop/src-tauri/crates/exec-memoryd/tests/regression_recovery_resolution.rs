//! Deliberate recovery preserves every version and checks every affected target.
use exec_memory_protocol::{Actor, CandidateStatus, MemoryProtocolError, MemoryScopeKind, Via};
use exec_memoryd::db::{
    queries_candidate as candidates, queries_memory as memories, write_operations, write_resolution,
};

#[path = "support/recovery_resolution.rs"]
mod support;
use support::{
    assert_preserved, draft, edit, external_edit, memory_v2, state, stop_receipts, token,
};

#[test]
fn current_version_resolution_rejects_stale_tokens_and_allows_a_new_edit() {
    let mut conn = memory_v2::migrated_database();
    let original = memories::create(
        &conn,
        &draft(None, "Original fact."),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let original_bytes = std::fs::read(original.path.as_ref().unwrap()).unwrap();
    stop_receipts(&conn);
    assert!(edit(&conn, &original, "Intended fact.", "recover-edit").is_err());
    conn.execute_batch("DROP TRIGGER stop_receipt").unwrap();
    let intended_bytes = std::fs::read(original.path.as_ref().unwrap()).unwrap();
    external_edit(&original, "Intended fact.", "First human fact.");
    write_operations::recover_pending(&mut conn).unwrap();
    let first = memories::get_memory(&conn, &original.id, None).unwrap();
    assert!(matches!(
        edit(&conn, &first, "New edit.", "blocked-edit"),
        Err(MemoryProtocolError::Conflict(_))
    ));
    let stale = token(&conn, &first, "recover-edit");
    let unrelated = memories::create(
        &conn,
        &draft(None, "Unrelated fact."),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    assert!(matches!(
        write_resolution::keep_current(
            &conn,
            "recover-edit",
            &stale,
            unrelated.read_ref.as_ref().unwrap()
        ),
        Err(MemoryProtocolError::Unauthorized(_))
    ));
    let selected_bytes = external_edit(&first, "First human fact.", "Latest human fact.");
    let latest = memories::get_memory(&conn, &original.id, None).unwrap();
    assert!(matches!(
        write_resolution::keep_current(
            &conn,
            "recover-edit",
            &stale,
            latest.read_ref.as_ref().unwrap()
        ),
        Err(MemoryProtocolError::Conflict(_))
    ));
    assert_eq!(state(&conn, "recover-edit"), "conflict");
    let checked = token(&conn, &latest, "recover-edit");
    write_resolution::keep_current(
        &conn,
        "recover-edit",
        &checked,
        latest.read_ref.as_ref().unwrap(),
    )
    .unwrap();
    write_resolution::keep_current(
        &conn,
        "recover-edit",
        &checked,
        latest.read_ref.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(state(&conn, "recover-edit"), "resolved");
    for bytes in [&original_bytes, &intended_bytes, &selected_bytes] {
        assert_preserved(&conn, "recover-edit:step:0", bytes);
    }
    write_operations::recover_pending(&mut conn).unwrap();
    assert_eq!(
        std::fs::read(latest.path.as_ref().unwrap()).unwrap(),
        selected_bytes
    );
    assert!(matches!(
        edit(&conn, &original, "Intended fact.", "recover-edit"),
        Err(MemoryProtocolError::Conflict(_))
    ));
    let changed = edit(&conn, &latest, "New edit.", "fresh-edit").unwrap();
    assert_eq!(changed.body, "New edit.");
    assert_eq!(changed.revision, latest.revision + 1);
    assert!(
        write_resolution::list(&conn, changed.read_ref.as_ref().unwrap())
            .unwrap()
            .is_empty()
    );
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_audit_events WHERE action='recovery_resolved'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn scope_move_resolution_checks_both_current_files_and_preserves_both() {
    let mut conn = memory_v2::migrated_database();
    let project = memory_v2::project(&conn, "move-target");
    let source = memories::create(
        &conn,
        &draft(None, "Original fact."),
        &Actor::user(),
        Via::Ui,
        None,
        None,
    )
    .unwrap();
    let destination_draft = draft(Some(&project.project_id), "Original fact.");
    conn.execute_batch("CREATE TRIGGER stop_stage BEFORE UPDATE OF stage ON memory_write_operations WHEN NEW.operation_id='recover-move' AND NEW.stage=1 BEGIN SELECT RAISE(ABORT,'injected stage failure'); END").unwrap();
    assert!(memories::update_checked_operation(
        &conn,
        &source.id,
        &destination_draft,
        source.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
        Some("recover-move")
    )
    .is_err());
    conn.execute_batch("DROP TRIGGER stop_stage").unwrap();
    external_edit(&source, "Original fact.", "Source human fact.");
    write_operations::recover_pending(&mut conn).unwrap();
    let destination = memories::get_memory(&conn, &source.id, Some(&project.project_id)).unwrap();
    let conflicts = write_resolution::list(&conn, destination.read_ref.as_ref().unwrap()).unwrap();
    assert_eq!(conflicts[0].targets.len(), 2);
    assert!(conflicts[0]
        .targets
        .iter()
        .any(|t| t.scope_kind == MemoryScopeKind::Project));
    assert!(conflicts[0]
        .targets
        .iter()
        .any(|t| t.scope_kind == MemoryScopeKind::UserGlobal));
    let stale = conflicts[0].resolution_token.as_ref().unwrap();
    let source_bytes = external_edit(&source, "Source human fact.", "Latest source fact.");
    assert!(
        matches!(
            write_resolution::keep_current(
                &conn,
                "recover-move",
                stale,
                destination.read_ref.as_ref().unwrap()
            ),
            Err(MemoryProtocolError::Conflict(_))
        ),
        "An unchanged anchor cannot hide a changed second target"
    );
    let checked = token(&conn, &destination, "recover-move");
    let destination_bytes = std::fs::read(destination.path.as_ref().unwrap()).unwrap();
    write_resolution::keep_current(
        &conn,
        "recover-move",
        &checked,
        destination.read_ref.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(
        std::fs::read(source.path.as_ref().unwrap()).unwrap(),
        source_bytes
    );
    assert_eq!(
        std::fs::read(destination.path.as_ref().unwrap()).unwrap(),
        destination_bytes
    );
    assert_preserved(&conn, "recover-move:step:0", &destination_bytes);
    assert_preserved(&conn, "recover-move:step:1", &source_bytes);
    assert!(matches!(
        memories::update_checked_operation(
            &conn,
            &source.id,
            &destination_draft,
            source.read_ref.as_ref(),
            &Actor::user(),
            Via::Ui,
            Some("recover-move")
        ),
        Err(MemoryProtocolError::Conflict(_))
    ));
}

#[test]
fn resolving_candidate_approval_releases_the_candidate_without_applying_old_effects() {
    let mut conn = memory_v2::migrated_database();
    let candidate = memory_v2::seed_candidate(&conn, &draft(None, "Candidate fact."), 0.9).unwrap();
    stop_receipts(&conn);
    assert!(candidates::approve_candidate(
        &mut conn,
        &candidate.id,
        candidates::CandidateApproval {
            operation_id: Some("recover-candidate"),
            ..Default::default()
        }
    )
    .is_err());
    conn.execute_batch("DROP TRIGGER stop_receipt").unwrap();
    let published = exec_memoryd::db::note_access::all_records(&conn, None, None, true)
        .unwrap()
        .pop()
        .unwrap();
    external_edit(&published, "Candidate fact.", "Human preserved fact.");
    write_operations::recover_pending(&mut conn).unwrap();
    let latest = memories::get_memory(&conn, &published.id, None).unwrap();
    let checked = token(&conn, &latest, "recover-candidate");
    write_resolution::keep_current(
        &conn,
        "recover-candidate",
        &checked,
        latest.read_ref.as_ref().unwrap(),
    )
    .unwrap();
    assert_eq!(
        candidates::get_candidate(&conn, &candidate.id)
            .unwrap()
            .status,
        CandidateStatus::Pending
    );
    assert!(matches!(
        candidates::approve_candidate(
            &mut conn,
            &candidate.id,
            candidates::CandidateApproval {
                operation_id: Some("recover-candidate"),
                ..Default::default()
            }
        ),
        Err(MemoryProtocolError::Conflict(_))
    ));
    let updated = candidates::update_candidate(
        &mut conn,
        &candidate.id,
        "Corrected title",
        "Corrected candidate fact.",
        MemoryScopeKind::UserGlobal,
        None,
    )
    .unwrap();
    assert_eq!(updated.body, "Corrected candidate fact.");
    candidates::dismiss_candidate(&mut conn, &candidate.id).unwrap();
    assert_eq!(
        candidates::get_candidate(&conn, &candidate.id)
            .unwrap()
            .status,
        CandidateStatus::Dismissed
    );
    assert_eq!(
        memories::get_memory(&conn, &published.id, None)
            .unwrap()
            .body,
        "Human preserved fact."
    );
}
