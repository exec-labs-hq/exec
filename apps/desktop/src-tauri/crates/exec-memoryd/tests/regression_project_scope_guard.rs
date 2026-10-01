use exec_memory_protocol::{errors::MemoryProtocolError, MemoryScopeKind};
use exec_memoryd::db::queries_candidate::{approve_candidate, update_candidate, CandidateApproval};
use exec_memoryd::db::run_migrations;
use rusqlite::Connection;

#[test]
fn database_refuses_new_project_rows_without_a_scope_id() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    assert!(conn.execute(
        "INSERT INTO memories (id, scope_kind, title, body, status, content_hash, created_at, updated_at)
         VALUES ('orphan', 'project', 'Title', 'Body', 'active', 'hash', 1, 1)",
        [],
    ).is_err());
    assert!(conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at)
         VALUES ('orphan-candidate', 'project', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1)",
        [],
    ).is_err());
    assert!(conn.execute(
        "INSERT INTO memories (id, scope_kind, scope_id, title, body, status, content_hash, created_at, updated_at)
         VALUES ('padded', 'project', '  proj_known  ', 'Title', 'Body', 'active', 'hash', 1, 1)",
        [],
    ).is_err());
    assert!(conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at)
         VALUES ('padded-candidate', 'project', '  proj_known  ', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1)",
        [],
    ).is_err());
}

#[test]
fn review_cannot_move_a_global_candidate_to_an_unassigned_project() {
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at)
         VALUES ('global-candidate', 'user_global', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1)",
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
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, status, origin, confidence, content_hash, created_at)
         VALUES ('project-candidate', 'project', 'proj_old', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1)",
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
    let mut conn = Connection::open_in_memory().unwrap();
    run_migrations(&mut conn).unwrap();
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, title, body, status, origin, confidence, content_hash, created_at)
         VALUES ('global-candidate', 'user_global', 'Title', 'Body', 'pending', 'scan', 1, 'hash', 1)",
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
