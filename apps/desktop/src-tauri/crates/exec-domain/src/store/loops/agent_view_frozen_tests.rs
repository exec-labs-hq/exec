//! Status and history are projections of the admitted pursuit, not later edits.
use super::pause_fixtures::NOW;
use super::report_fixtures::ready_fixture;
use crate::loops::brief::{build_brief, BriefContext};
use crate::sessions::spec::{AgentStartSpec, Workspace};
use crate::store::Store;

const FOLDER: &str = "EXE-7-port-config";

fn write_plan(root: &std::path::Path, folder: &str, checklist: &str) {
    let path = root.join(".exec/plans").join(folder);
    std::fs::create_dir_all(&path).unwrap();
    std::fs::write(path.join("request.md"), "Original request").unwrap();
    std::fs::write(path.join("plan.md"),format!(
        "---\nexec: plan/v1\nid: EXE-7\nkind: feature\nstatus: building\ntitle: Original\nsummary: Keep the original work.\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Approved by human.\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n{checklist}"
    )).unwrap();
}

fn fixture(policy: &str, attached: bool) -> (Store, tempfile::TempDir, String) {
    let store = ready_fixture(None);
    let root = tempfile::tempdir().unwrap();
    write_plan(root.path(), FOLDER, "- [x] C1 One\n- [ ] C2 Two\n");
    let brief = build_brief("Original admitted goal", &BriefContext::default());
    let mut tags = vec![
        format!("plan-policy:{policy}"),
        "archive-achieved:false".into(),
    ];
    if attached {
        tags.push(format!("plan:{FOLDER}"));
    }
    let spec = AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::Existing {
            thread_id: "thread-1".into(),
        },
        harness_id: "codex".into(),
        model_id: Some("original-model".into()),
        effort: Some("high".into()),
        prompt: brief.clone(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags,
        isolation: None,
    }
    .freeze()
    .unwrap();
    let db = store.lock_connection().unwrap();
    db.execute(
        "UPDATE threads SET worktree_path=?1 WHERE id='thread-1'",
        [root.path().to_str().unwrap()],
    )
    .unwrap();
    db.execute("UPDATE runs SET pursuit_id='run-1',start_spec_json=?1,start_spec_sha256=?2,brief_snapshot=?3,max_run_seconds=600,pursuit_deadline_at_ms=?4,created_at_ms=?5 WHERE id='run-1'",rusqlite::params![spec.json,spec.sha256,brief,NOW+600_000,NOW]).unwrap();
    drop(db);
    (store, root, brief)
}

fn continuation(store: &Store) {
    store.lock_connection().unwrap().execute_batch(
        "UPDATE runs SET phase='settled',outcome='succeeded',verdict='continue' WHERE id='run-1';
         INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
           thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,
           created_at_ms,updated_at_ms,pursuit_id,pursuit_deadline_at_ms,previous_run_id,start_spec_json)
         SELECT 'run-2',loop_id,loop_version,user_id,organization_id,repository_id,2,trigger,
           thread_id,parent_conversation_id,'running','Continuation brief',300,report_timestamp_ms,
           created_at_ms+300000,updated_at_ms,pursuit_id,pursuit_deadline_at_ms,'run-1',start_spec_json FROM runs WHERE id='run-1';"
    ).unwrap();
}

#[test]
fn status_keeps_first_admitted_brief_duration_deadline_and_agent_after_edits() {
    let (store, _root, brief) = fixture("none", false);
    continuation(&store);
    store.lock_connection().unwrap().execute_batch("UPDATE loops SET goal='Replacement goal',time_limit_seconds=60,harness_id='claude_code',model_id='replacement',effort='low',plan_policy='agent',delete_workspace_on_achieved=1;").unwrap();
    let status = store.loop_status("user-1", "run-2").unwrap().unwrap();
    assert_eq!(status.loop_info.goal, brief);
    assert_eq!(status.run.time_limit_seconds, Some(600));
    assert_eq!(status.run.deadline_at_ms, Some(NOW + 600_000));
    let value = serde_json::to_value(&status).unwrap();
    assert_eq!(value["loop"]["settings"]["harnessId"], "codex");
    assert_eq!(value["loop"]["settings"]["modelId"], "original-model");
    assert_eq!(value["loop"]["settings"]["effort"], "high");
    assert_eq!(value["loop"]["settings"]["planPolicy"], "none");
    assert_eq!(
        value["loop"]["settings"]["deleteWorkspaceOnAchieved"],
        false
    );
}

#[test]
fn attached_plan_progress_uses_frozen_folder_without_a_plan_session() {
    let (store, _root, _brief) = fixture("none", true);
    store
        .lock_connection()
        .unwrap()
        .execute_batch("UPDATE loops SET plan_ref=NULL,plan_policy='agent';")
        .unwrap();
    let status = store.loop_status("user-1", "run-1").unwrap().unwrap();
    let plan = status
        .plan
        .expect("attached Plan is part of the admitted pursuit");
    assert_eq!(
        (
            plan.folder.as_str(),
            plan.status.as_str(),
            plan.done,
            plan.total
        ),
        (FOLDER, "building", 1, 2)
    );
    continuation(&store);
    store.lock_connection().unwrap().execute_batch("UPDATE runs SET phase='settled',outcome='succeeded',verdict='achieved' WHERE id='run-2';
     INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id) VALUES('new-run','loop-1',1,'user-1','','repo-1',3,'manual','thread-1','running','new',60,1,1,1,'new-run');").unwrap();
    let history = store.loop_history("user-1", "new-run", 3).unwrap().unwrap();
    assert_eq!(history[0].plan_folder.as_deref(), Some(FOLDER));
}

#[test]
fn frozen_none_does_not_adopt_an_unrelated_new_plan_session() {
    let (store, _root, _) = fixture("none", false);
    store.lock_connection().unwrap().execute("INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms) VALUES('conv-1','user-1','repo-1',?1,'thread-1',1)",[FOLDER]).unwrap();
    assert!(store
        .loop_status("user-1", "run-1")
        .unwrap()
        .unwrap()
        .plan
        .is_none());
}

#[test]
fn frozen_agent_plan_uses_its_first_conversation_instead_of_a_newer_session() {
    let (store, root, _) = fixture("agent", false);
    write_plan(root.path(), "EXE-7-unrelated", "- [x] C1 Other\n");
    let db = store.lock_connection().unwrap();
    db.execute("INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms) VALUES('conv-1','user-1','repo-1',?1,'thread-1',1)",[FOLDER]).unwrap();
    db.execute_batch("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at) VALUES('later-conv','thread-1','user-1','Other','codex',1,1);
     INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms) VALUES('later-conv','user-1','repo-1','EXE-7-unrelated','thread-1',2);").unwrap();
    drop(db);
    continuation(&store);
    assert_eq!(
        store
            .loop_status("user-1", "run-2")
            .unwrap()
            .unwrap()
            .plan
            .unwrap()
            .folder,
        FOLDER
    );
}

#[test]
fn malformed_frozen_specs_and_ambiguous_plan_tags_fail_closed() {
    for corruption in [
        "broken",
        r#"{"repositoryId":"repo-1","workspace":{"mode":"existing","threadId":"thread-1"},"harnessId":"codex","modelId":null,"effort":null,"prompt":"goal","planningRequest":null,"requires":[],"tags":["plan-policy:none","plan-policy:agent"]}"#,
    ] {
        let (store, _root, _) = fixture("none", true);
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE runs SET start_spec_json=?1 WHERE id='run-1'",
                [corruption],
            )
            .unwrap();
        assert!(
            store.loop_status("user-1", "run-1").is_err(),
            "{corruption}"
        );
    }
}

#[test]
fn a_malformed_attached_checklist_stays_unknown_in_the_status_projection() {
    let (store, root, _) = fixture("none", true);
    write_plan(root.path(), FOLDER, "- [x] C1 One\n- [x] C1 Duplicate\n");
    let plan = store
        .loop_status("user-1", "run-1")
        .unwrap()
        .unwrap()
        .plan
        .unwrap();
    assert_eq!(plan.status, "unknown");
}

#[test]
fn foreign_or_removed_projects_are_not_status_authority() {
    for sql in ["UPDATE repositories SET deleted_at=1;","INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1); UPDATE repositories SET user_id='other';"] {
        let (store,_root,_) = fixture("none",true);
        store.lock_connection().unwrap().execute_batch(sql).unwrap();
        assert!(store.loop_status("user-1","run-1").unwrap().is_none(),"{sql}");
        assert!(store.loop_history("user-1","run-1",3).unwrap().is_none(),"{sql}");
    }
}

#[test]
fn null_legacy_specs_keep_current_configuration_fallback() {
    let store = ready_fixture(None);
    let status = store.loop_status("user-1", "run-1").unwrap().unwrap();
    assert_eq!(status.loop_info.goal, "Keep CI green");
    assert_eq!(status.run.time_limit_seconds, Some(3600));
}

#[test]
fn a_worktree_from_another_owned_project_is_not_the_runs_workspace() {
    let (store, _root, _) = fixture("none", true);
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
         VALUES('other-repo','user-1','Other','local','/tmp/other','main',1,1);
         UPDATE threads SET repository_id='other-repo' WHERE id='thread-1';",
    ).unwrap();
    let status = store.loop_status("user-1", "run-1").unwrap().unwrap();
    assert!(status.plan.is_none());
    assert!(
        status.workspace.is_none(),
        "a Run cannot adopt another project's worktree"
    );
}
