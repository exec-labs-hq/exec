//! Regressions for the trusted achievement cleanup boundary.

use super::*;
use crate::loops::verdict::Verdict;
use crate::sessions::spec::{AgentStartSpec, Workspace};
use crate::store::loops::pause_fixtures::NOW;
use crate::store::loops::report_fixtures::{accepted, ready_fixture, report};

pub(super) fn fixture(tags: &[&str]) -> Store {
    let store = ready_fixture(None);
    accepted(report(
        &store,
        Verdict::Achieved,
        "Done.",
        Some("Saved report"),
        NOW,
    ));
    let spec = AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::Existing {
            thread_id: "thread-1".into(),
        },
        harness_id: "codex".into(),
        model_id: None,
        effort: None,
        prompt: "Do the work".into(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags: tags.iter().map(|s| s.to_string()).collect(),
        isolation: None,
    }
    .freeze()
    .unwrap();
    let db = store.lock_connection().unwrap();
    db.execute(
        "UPDATE runs SET start_spec_json=?1,start_spec_sha256=?2 WHERE id='run-1'",
        rusqlite::params![spec.json, spec.sha256],
    )
    .unwrap();
    db.execute("INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms,closed_at_ms) VALUES('k','user-1','repo-1',?1,?2,'thread-1','conv-1','prompted',?3,'[]',1,1,?4)",rusqlite::params![spec.json,spec.sha256,NOW+1000,NOW]).unwrap();
    drop(db);
    store
}

#[test]
fn achieved_closed_parent_requires_actual_archive_work() {
    let store = fixture(&["archive-achieved:true"]);
    let rows = store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap();
    assert_eq!(
        rows.len(),
        1,
        "closed achieved Runs must reach durable workspace cleanup"
    );
    assert_eq!(rows[0].thread_id, "thread-1");
}

#[test]
fn frozen_cleanup_setting_wins_edits_and_invalid_tags_fail_closed() {
    for (tags, current, expected) in [
        (vec!["archive-achieved:true"], 0, 1),
        (vec!["archive-achieved:false"], 1, 0),
        (vec!["archive-achieved:maybe"], 1, 0),
        (
            vec!["archive-achieved:true", "archive-achieved:false"],
            1,
            0,
        ),
        (vec![], 1, 1),
        (vec![], 0, 0),
    ] {
        let store = fixture(&tags);
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE loops SET delete_workspace_on_achieved=?1",
                [current],
            )
            .unwrap();
        assert_eq!(
            store
                .achieved_archive_candidates("user-1", NOW + 1, 20)
                .unwrap()
                .len(),
            expected,
            "{tags:?}"
        );
    }
    let store = fixture(&[]);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE runs SET start_spec_json='broken';")
        .unwrap();
    assert!(store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .is_empty());
}

#[test]
fn unclosed_failed_paused_and_foreign_targets_never_enter_cleanup() {
    for sql in [
        "UPDATE agent_start_requests SET closed_at_ms=NULL;",
        "UPDATE runs SET phase='running',outcome=NULL,ended_at_ms=NULL;",
        "UPDATE runs SET outcome='failed',verdict='blocked';",
        "UPDATE runs SET outcome='time_limit_exceeded',verdict=NULL;",
        "UPDATE runs SET verdict='continue';",
        "UPDATE repositories SET deleted_at=2;",
        "UPDATE threads SET deleted_at=2;",
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1); UPDATE loops SET user_id='other';",
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1); UPDATE repositories SET user_id='other';",
    ] {
        let store=fixture(&["archive-achieved:true"]);
        store.lock_connection().unwrap().execute_batch(sql).unwrap();
        assert!(store.achieved_archive_candidates("user-1", NOW+1,20).unwrap().is_empty(),"{sql}");
    }
}

#[test]
fn pending_user_start_in_the_same_workspace_blocks_cleanup() {
    let store = fixture(&["archive-achieved:true"]);
    store.lock_connection().unwrap().execute_batch("INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms) SELECT 'new','user-1',repository_id,spec_json,spec_sha256,thread_id,'new-conv','accepted',deadline_at_ms,tags,2,2 FROM agent_start_requests WHERE idempotency_key='k';").unwrap();
    assert!(!store
        .achieved_archive_workspace_idle("user-1", "thread-1")
        .unwrap());
    assert!(store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .is_empty());
}

#[test]
fn claims_and_result_writes_are_fenced_and_retries_stop_at_three() {
    let store = fixture(&["archive-achieved:true"]);
    let mut now = NOW + 1;
    for attempt in 1..=3 {
        let old = store
            .achieved_archive_candidates("user-1", now, 20)
            .unwrap()
            .remove(0);
        let task = store.claim_achieved_archive(&old, now).unwrap().unwrap();
        assert_eq!(task.ledger.attempt, attempt);
        assert!(store.claim_achieved_archive(&old, now).unwrap().is_none());
        assert!(store
            .record_achieved_archive(&task, ArchiveStage::Failed, None, now)
            .unwrap());
        assert!(!store
            .record_achieved_archive(&task, ArchiveStage::Running, Some("op-late"), now)
            .unwrap());
        assert!(store
            .achieved_archive_candidates("user-1", now + 1, 20)
            .unwrap()
            .is_empty());
        now += 5_000 * (1_i64 << (attempt - 1));
    }
    assert!(store
        .achieved_archive_candidates("user-1", now + 1_000_000, 20)
        .unwrap()
        .is_empty());
}

#[test]
fn archived_thread_repairs_missing_operation_receipt_and_does_not_rearchive_on_restore() {
    let store = fixture(&["archive-achieved:true"]);
    let row = store
        .achieved_archive_candidates("user-1", NOW + 1, 20)
        .unwrap()
        .remove(0);
    let task = store
        .claim_achieved_archive(&row, NOW + 1)
        .unwrap()
        .unwrap();
    // Legacy archive completion predates the atomic lifecycle receipt hook.
    store.lock_connection().unwrap().execute_batch(
        "UPDATE threads SET state='archived',archive_commit='snapshot',archived_at=2 WHERE id='thread-1';",
    ).unwrap();
    let rows = store
        .achieved_archive_candidates("user-1", NOW + 2, 20)
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert!(store
        .record_achieved_archive(&task, ArchiveStage::Done, Some("op-recovered"), NOW + 2)
        .unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE threads SET state='active';")
        .unwrap();
    assert!(store
        .achieved_archive_candidates("user-1", NOW + 1_000_000, 20)
        .unwrap()
        .is_empty());
}

#[test]
fn due_rows_are_bounded_and_recently_claimed_work_does_not_starve_next_row() {
    let store = fixture(&["archive-achieved:true"]);
    store.lock_connection().unwrap().execute_batch("INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id,verdict,ended_at_ms,start_spec_json) SELECT 'run-2',loop_id,loop_version,user_id,organization_id,repository_id,2,trigger,thread_id,parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,'pursuit-2',verdict,ended_at_ms,start_spec_json FROM runs WHERE id='run-1';").unwrap();
    let first = store
        .achieved_archive_candidates("user-1", NOW + 1, 1)
        .unwrap();
    assert_eq!(first.len(), 1);
    let claimed = store
        .claim_achieved_archive(&first[0], NOW + 1)
        .unwrap()
        .unwrap();
    let next = store
        .achieved_archive_candidates("user-1", NOW + 1, 1)
        .unwrap();
    assert_eq!(next.len(), 1);
    assert_ne!(claimed.run_id, next[0].run_id);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loop_run_events SET text='bad metadata' WHERE kind='archive'",
            [],
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loop_run_events SET text=?1 WHERE kind='archive'",
            [r#"{"stage":"failed","attempt":1,"not_before_ms":0}"#],
        )
        .unwrap();
    assert_eq!(
        store
            .achieved_archive_candidates("user-1", NOW + 1_000_000, 20)
            .unwrap()
            .len(),
        1,
        "corrupt cleanup metadata fails closed without blocking another Run"
    );
}
