//! Plan refusal leaves no verdict, report, notice, or achieved cleanup target.
use super::pause_fixtures::{text, NOW};
use super::report_fixtures::{accepted, ready_fixture, report};
use super::report_types::ReportOutcome;
use crate::loops::verdict::Verdict;
use crate::sessions::spec::{AgentStartSpec, Workspace};
use crate::store::Store;

const FOLDER: &str = "EXE-7-port-config";

fn fixture(policy: &str, checklist: &str) -> (Store, tempfile::TempDir) {
    let store = ready_fixture(None);
    let worktree = tempfile::tempdir().unwrap();
    let folder = worktree.path().join(".exec/plans").join(FOLDER);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("request.md"), "Port the config.\n").unwrap();
    std::fs::write(folder.join("plan.md"), format!(
        "---\nexec: plan/v1\nid: EXE-7\nkind: feature\nstatus: done\ntitle: Port\nsummary: Move it.\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Approved by human.\n\n{checklist}"
    )).unwrap();
    let mut tags = vec![
        format!("plan-policy:{policy}"),
        "archive-achieved:true".into(),
        "scheduled:false".into(),
    ];
    if policy == "none" {
        tags.push(format!("plan:{FOLDER}"));
    }
    let spec = AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::Existing {
            thread_id: "thread-1".into(),
        },
        harness_id: "codex".into(),
        model_id: None,
        effort: None,
        prompt: "Port the config".into(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags,
    }
    .freeze()
    .unwrap();
    let db = store.lock_connection().unwrap();
    // Opposite live settings ensure the admitted spec owns the Plan gate.
    db.execute_batch(
        "UPDATE loops SET plan_policy='none',plan_ref=NULL,delete_workspace_on_achieved=0;",
    )
    .unwrap();
    db.execute(
        "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
        [worktree.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute(
        "UPDATE runs SET start_spec_json=?1,start_spec_sha256=?2 WHERE id='run-1'",
        rusqlite::params![spec.json, spec.sha256],
    )
    .unwrap();
    db.execute("INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms) VALUES('conv-1','user-1','repo-1',?1,'thread-1',1)", [FOLDER]).unwrap();
    db.execute("INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms,closed_at_ms) VALUES('plan-gate','user-1','repo-1',?1,?2,'thread-1','conv-1','prompted',?3,'[]',1,1,?4)",rusqlite::params![spec.json,spec.sha256,NOW+1000,NOW]).unwrap();
    drop(db);
    (store, worktree)
}

fn unchanged_and_not_cleanup(store: &Store) {
    let db = store.lock_connection().unwrap();
    assert_eq!(text(&db,"SELECT phase||'|'||COALESCE(verdict,'none')||'|'||COALESCE(children_closed_at_ms,'open') FROM runs WHERE id='run-1'"), "running|none|open");
    for table in ["loop_run_reports", "notifications", "loop_run_events"] {
        assert_eq!(
            text(&db, &format!("SELECT COUNT(*) FROM {table}")),
            "0",
            "{table}"
        );
    }
    assert_eq!(text(&db, "SELECT completed_at_ms FROM loops"), "NULL");
    drop(db);
    assert!(
        store
            .achieved_archive_candidates("user-1", NOW + 1, 20)
            .unwrap()
            .is_empty(),
        "refusal must never reach cleanup"
    );
}

#[test]
fn unchecked_done_plan_refuses_both_agent_and_attached_plan_achievement() {
    for policy in ["agent", "none"] {
        let (store,_root) = fixture(policy,"## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [ ] C2 Two\n");
        assert!(
            matches!(
                report(&store, Verdict::Achieved, "Done", Some("Saved report"), NOW),
                ReportOutcome::PlanOpen { done: 1, total: 2 }
            ),
            "{policy}"
        );
        unchanged_and_not_cleanup(&store);
    }
}

#[test]
fn malformed_done_plan_refuses_achievement_instead_of_archiving() {
    for policy in ["agent", "none"] {
        let (store,_root) = fixture(policy,"## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [x] C1 Duplicate\n");
        assert!(
            matches!(
                report(&store, Verdict::Achieved, "Done", Some("Saved report"), NOW),
                ReportOutcome::PlanUnavailable
            ),
            "{policy}"
        );
        unchanged_and_not_cleanup(&store);
    }
}

#[test]
fn a_checked_done_plan_settles_once_and_becomes_cleanup_eligible() {
    for policy in ["agent", "none"] {
        let (store,_root) = fixture(policy,"## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [x] C2 Two\n");
        accepted(report(
            &store,
            Verdict::Achieved,
            "Done",
            Some("Saved report"),
            NOW,
        ));
        assert!(
            accepted(report(
                &store,
                Verdict::Achieved,
                "Done",
                Some("Saved report"),
                NOW + 1
            ))
            .replay
        );
        assert_eq!(
            text(
                &store.lock_connection().unwrap(),
                "SELECT COUNT(*) FROM loop_run_reports"
            ),
            "1"
        );
        assert_eq!(
            store
                .achieved_archive_candidates("user-1", NOW + 1, 20)
                .unwrap()
                .len(),
            1
        );
    }
}
