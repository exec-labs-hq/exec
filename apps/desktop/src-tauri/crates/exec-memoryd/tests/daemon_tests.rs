//! Integration tests for exec-memoryd (storage, FTS search, candidates, redaction).

use exec_memory_protocol::types::*;
use exec_memory_protocol::{Actor, MemoryDraft, MemoryMutationAuthority, RawDraft, Via};
use exec_memoryd::config::MemoryConfig;
use exec_memoryd::db::queries_candidate::*;
use exec_memoryd::db::queries_feedback::submit_feedback;
use exec_memoryd::db::queries_memory::*;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::{create_backup, run_migrations, DbHandle};
use exec_memoryd::ingest::redact::scrub_secrets;
use exec_memoryd::search::execute_search;
use tempfile::tempdir;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[tokio::test]
async fn test_migrations_and_backup() {
    let tmp = tempdir().unwrap();
    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();

    let db = DbHandle::open(&config.db_path).unwrap();
    db.with_write(|conn| {
        run_migrations(conn).unwrap();
        Ok(())
    })
    .await
    .unwrap();

    let backup_path = create_backup(&config.db_path, &config.backup_dir).unwrap();
    assert!(backup_path.exists());
}

#[tokio::test]
async fn test_memory_crud_and_fts_search() {
    let tmp = tempdir().unwrap();
    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();

    let db = DbHandle::open(&config.db_path).unwrap();
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        // Insert memory
        let mem = insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some("proj_1"),
            "Fix for E0308 mismatched types",
            "When encountering mismatched types, cast sequence using try_into()",
            &[],
        )?;

        assert_eq!(mem.status, MemoryStatus::Active);

        // Search memory
        let results = execute_search(conn, "mismatched types", Some("proj_1"), true, 10)?;
        assert!(!results.is_empty());
        assert_eq!(results[0].memory_id, mem.id);
        assert!(results[0].score > 0.0);

        // Update memory
        let draft = MemoryDraft::tidy(RawDraft {
            title: "Updated title".into(),
            lines: vec!["Updated body".into()],
            labels: vec!["updated".into()],
            applies_when: None,
            refs: vec![],
            scope_kind: MemoryScopeKind::Project,
            scope_id: Some("proj_1".into()),
        })
        .unwrap();
        let updated = update_memory(conn, &mem.id, &draft, &Actor::user(), Via::Ui)?;
        assert_eq!(updated.title, "Updated title");
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.labels, vec!["updated".to_string()]);

        // Submit feedback
        submit_feedback(
            conn,
            &mem.id,
            FeedbackRating::Helpful,
            Some("Worked great"),
            &MemoryMutationAuthority::Person,
        )?;
        let refreshed = get_memory(conn, &mem.id, Some("proj_1"))?;
        assert_eq!(refreshed.helpful_count, 1);

        // Archive memory. It stays available to the Console and intake index, but
        // never returns from agent-facing search.
        let archived = archive_memory(conn, &mem.id, &Actor::user(), Via::Ui)?;
        assert_eq!(archived.status, MemoryStatus::Archived);
        assert_eq!(
            get_memory(conn, &mem.id, Some("proj_1"))?.status,
            MemoryStatus::Archived
        );
        assert!(execute_search(conn, "updated", Some("proj_1"), true, 10)?.is_empty());
        let fts_rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM memory_fts WHERE memory_id = ?1",
                [&mem.id],
                |row| row.get(0),
            )
            .map_err(|error| {
                exec_memory_protocol::MemoryProtocolError::Internal(error.to_string())
            })?;
        assert_eq!(fts_rows, 1);

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_candidate_lifecycle() {
    let tmp = tempdir().unwrap();
    let config = MemoryConfig::new(tmp.path());
    config.ensure_directories().unwrap();

    let db = DbHandle::open(&config.db_path).unwrap();
    db.with_write(|conn| {
        run_migrations(conn).unwrap();

        // Create candidate
        let draft = MemoryDraft::tidy(RawDraft {
            title: "Always run typecheck".into(),
            lines: vec!["Ensure npm run typecheck passes before committing".into()],
            labels: vec!["preference".into()],
            applies_when: None,
            refs: vec![],
            scope_kind: MemoryScopeKind::UserGlobal,
            scope_id: None,
        })
        .unwrap();
        let cand = memory_v2::seed_candidate(conn, &draft, CandidateOrigin::Legacy, 1.0)?;
        assert_eq!(cand.status, CandidateStatus::Pending);

        // List candidates
        let list = list_candidates(conn, Some(CandidateStatus::Pending), 10)?;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].labels, vec!["preference".to_string()]);
        assert_eq!(list[0].scope_kind, MemoryScopeKind::UserGlobal);
        assert_eq!(list[0].origin, CandidateOrigin::Legacy);

        // Approve candidate into memory
        let approved = approve_candidate(
            conn,
            &cand.id,
            CandidateApproval {
                title: Some("Always run typecheck before commit"),
                ..Default::default()
            },
        )?;
        assert_eq!(approved.title, "Always run typecheck before commit");
        assert_eq!(approved.created_by, Actor::user());

        // Candidate status should now be approved
        let cand_after = get_candidate(conn, &cand.id)?;
        assert_eq!(cand_after.status, CandidateStatus::Approved);

        Ok(())
    })
    .await
    .unwrap();
}

#[test]
fn test_redaction_secrets() {
    let raw =
        "Connect to API with Bearer token_secret_1234567890 and key sk-abcdef1234567890123456";
    let res = scrub_secrets(raw, None, None);
    assert!(!res.content.contains("Bearer token_secret_1234567890"));
    assert!(!res.content.contains("sk-abcdef1234567890123456"));
    assert!(res.content.contains("[REDACTED]"));
}
