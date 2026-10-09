use exec_memory_protocol::{errors::MemoryProtocolError, MemoryScopeKind};
use exec_memoryd::db::queries_candidate::{approve_candidate, update_candidate, CandidateApproval};
#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn database_refuses_new_project_rows_without_a_scope_id() {
    let mut conn = memory_v2::migrated_database();
    assert!(exec_memoryd::db::queries_memory::insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        None,
        "Title",
        "Body",
        &[]
    )
    .is_err());
    assert!(conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('orphan-candidate', 'project', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new')",
        [],
    ).is_err());
    assert!(conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('padded-candidate', 'project', '  proj_known  ', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new')",
        [],
    ).is_err());
}

#[test]
fn review_cannot_move_a_global_candidate_to_an_unassigned_project() {
    let mut conn = memory_v2::migrated_database();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('global-candidate', 'user_global', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new')",
        [],
    ).unwrap();

    assert!(matches!(
        update_candidate(
            &mut conn,
            "global-candidate",
            "Title",
            "Body",
            MemoryScopeKind::Project,
            None
        ),
        Err(MemoryProtocolError::InvalidRequest(_))
    ));
    assert!(matches!(
        approve_candidate(
            &mut conn,
            "global-candidate",
            CandidateApproval {
                scope_kind: Some(MemoryScopeKind::Project),
                ..CandidateApproval::default()
            }
        ),
        Err(MemoryProtocolError::InvalidRequest(_))
    ));
}

#[test]
fn moving_a_candidate_to_global_clears_its_old_project_id() {
    let mut conn = memory_v2::migrated_database();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('project-candidate', 'project', 'proj_old', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new')",
        [],
    ).unwrap();
    let updated = update_candidate(
        &mut conn,
        "project-candidate",
        "Title",
        "Body",
        MemoryScopeKind::UserGlobal,
        Some("proj_old"),
    )
    .unwrap();
    assert_eq!(updated.scope_id, None);
}

#[test]
fn candidate_project_edits_normalize_scope_whitespace() {
    let mut conn = memory_v2::migrated_database();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('global-candidate', 'user_global', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1, 'new')",
        [],
    ).unwrap();
    let updated = update_candidate(
        &mut conn,
        "global-candidate",
        "Title",
        "Body",
        MemoryScopeKind::Project,
        Some("  proj_known  "),
    )
    .unwrap();
    assert_eq!(updated.scope_id.as_deref(), Some("proj_known"));
}

#[test]
fn candidate_review_edits_refresh_the_fingerprint_without_approving_the_lesson() {
    let mut conn = memory_v2::migrated_database();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at, relation)
         VALUES ('edited-candidate', 'user_global', 'Old title', 'Old body', 'pending', 'scan', 1, 'old-hash', 1, 'new')",
        [],
    ).unwrap();
    let updated = update_candidate(
        &mut conn,
        "edited-candidate",
        "Check the current checkout",
        "Use the current project guide.\nVerify referenced files exist.",
        MemoryScopeKind::Project,
        Some("proj_known"),
    )
    .unwrap();
    let hash: String = conn
        .query_row(
            "SELECT content_hash FROM memory_candidates WHERE id = ?1",
            [&updated.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        hash,
        exec_memoryd::fingerprint::memory_fingerprint(
            &updated.title,
            &updated.body.lines().map(str::to_string).collect::<Vec<_>>(),
        )
    );
    assert_eq!(
        updated.status,
        exec_memory_protocol::CandidateStatus::Pending
    );
    assert_eq!(updated.reviewed_at, None);
}
