//! Integration tests for exec-memoryd (storage, FTS search, candidates, redaction).

use exec_memory_protocol::types::*;
use exec_memory_protocol::{Actor, MemoryDraft, RawDraft, Via};
use exec_memoryd::db::queries_candidate::*;
use exec_memoryd::db::queries_feedback::submit_feedback;
use exec_memoryd::db::queries_memory::*;
use exec_memoryd::db::queries_memory_state::archive_memory;
use exec_memoryd::db::DbHandle;
use exec_memoryd::ingest::redact::scrub_secrets;
use exec_memoryd::search::execute_search;
use tempfile::tempdir;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[tokio::test]
async fn test_runtime_baseline_reuses_the_exec_database() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());

    let db = DbHandle::open(&config.db_path).unwrap();
    let fixture_root = tmp.path().to_path_buf();
    db.with_write(move |conn| {
        memory_v2::configure(conn, &fixture_root);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 3);
        Ok(())
    })
    .await
    .unwrap();

    assert!(config.db_path.ends_with("exec.db"));
    assert!(config.db_path.exists());
}

#[tokio::test]
async fn test_memory_crud_and_fts_search() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());

    let db = DbHandle::open(&config.db_path).unwrap();
    let fixture_root = tmp.path().to_path_buf();
    db.with_write(move |conn| {
        memory_v2::configure(conn, &fixture_root);

        let project = memory_v2::project(conn, "repository");
        // Insert memory
        let mem = insert_memory_text(
            conn,
            MemoryScopeKind::Project,
            Some(&project.project_id),
            "Fix for E0308 mismatched types",
            "When encountering mismatched types, cast sequence using try_into()",
            &[],
        )?;

        assert_eq!(mem.status, MemoryStatus::Active);

        // Search memory
        let results = execute_search(
            conn,
            "mismatched types",
            Some(&project.project_id),
            true,
            10,
        )?;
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
            scope_id: Some(project.project_id.clone()),
        })
        .unwrap();
        let updated = update_memory(conn, &mem.id, &draft, &Actor::user(), Via::Ui)?;
        assert_eq!(updated.title, "Updated title");
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.labels, vec!["updated".to_string()]);

        // Submit feedback
        submit_feedback(conn, &mem.id, FeedbackRating::Helpful, Some("Worked great"))?;
        let refreshed = get_memory(conn, &mem.id, Some(&project.project_id))?;
        assert_eq!(refreshed.helpful_count, 1);

        // Archive memory. It stays available to the Console and intake index, but
        // never returns from agent-facing search.
        let archived = archive_memory(conn, &mem.id, &Actor::user(), Via::Ui)?;
        assert_eq!(archived.status, MemoryStatus::Archived);
        assert_eq!(
            get_memory(conn, &mem.id, Some(&project.project_id))?.status,
            MemoryStatus::Archived
        );
        assert!(execute_search(conn, "updated", Some(&project.project_id), true, 10)?.is_empty());
        let records = exec_memoryd::db::note_access::all_records(
            conn,
            Some(&project.project_id),
            None,
            false,
        )?;
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].status, MemoryStatus::Archived);
        assert!(std::fs::read_to_string(records[0].path.as_ref().unwrap())
            .unwrap()
            .contains("status: archived"));

        Ok(())
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn test_candidate_lifecycle() {
    let tmp = tempdir().unwrap();
    let config = memory_v2::daemon_config(tmp.path());

    let db = DbHandle::open(&config.db_path).unwrap();
    let fixture_root = tmp.path().to_path_buf();
    db.with_write(move |conn| {
        memory_v2::configure(conn, &fixture_root);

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
        let cand = memory_v2::seed_candidate(conn, &draft, 1.0)?;
        assert_eq!(cand.status, CandidateStatus::Pending);

        // List candidates
        let list = list_candidates(conn, Some(CandidateStatus::Pending), 10)?;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].labels, vec!["preference".to_string()]);
        assert_eq!(list[0].scope_kind, MemoryScopeKind::UserGlobal);
        assert_eq!(list[0].origin, CandidateOrigin::Scan);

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
