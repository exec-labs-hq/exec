//! Canonical Run detail and history produced by the real store queries.

use exec_domain::store::loops::RunPage;
use exec_domain::store::Store;
use serde_json::{json, Value};

const SEED: &str = "
INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
  VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
  VALUES('wt-main','repo-1','user-1','One',1,1,1,'wt-main','/tmp/exec-1');
INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
  VALUES('conv-main','wt-main','user-1','One','codex',1,1);
INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,schedule_json,
                  schedule_state,time_limit_seconds,next_due_at_ms,pause_source,created_at_ms,updated_at_ms)
  VALUES('loop-1','user-1','','repo-1','nightly','Nightly','g',
         '{\"times\":[\"07:00\"],\"weekdays\":127,\"timezone\":\"UTC\"}','paused',3600,NULL,'system',1,1);
INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                 thread_id,parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,
                 report_timestamp_ms,created_at_ms,updated_at_ms,started_at_ms,ended_at_ms,pursuit_id,
                 pause_code,verdict,verdict_summary)
  VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'schedule','wt-main','conv-main','settled','failed','b',60,
         1,1,1,1760000000000,1760000010000,'pursuit-1','blocked','blocked',
         'Should we keep backward-compatible columns during rollout?');
INSERT INTO loop_run_events(run_id,seq,at_ms,kind,code,text) VALUES('run-1',1,1,'started',NULL,'x');
INSERT INTO loop_run_reports(run_id,markdown,created_at_ms) VALUES('run-1','r',1);";

fn store() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(SEED)
        .unwrap();
    store
}

fn page(store: &Store) -> RunPage {
    let mut page = store
        .loop_run_page("user-1", "loop-1", "run-1", 1_760_000_020_000)
        .unwrap()
        .expect("seeded run page");
    assert!(page.pause.is_some() && page.workspace.is_some());
    assert_eq!((page.events.len(), page.report.is_some()), (1, true));
    // Pin the values the golden documents; the shape stays the real DTO.
    page.loop_info.name = "Nightly Audit".into();
    page.loop_info.goal = "Audit test stability across workspaces.".into();
    page.loop_info.pause_reason = Some("needs_human".into());
    let pause = page.pause.as_mut().unwrap();
    pause.code = "agent_question".into();
    pause.title = "Waiting for your answer".into();
    pause.happened = "The agent paused to confirm the migration strategy.".into();
    pause.issue = "Should the migration drop legacy columns?".into();
    pause.next = "Answer below to resume this run.".into();
    pause.detail = None;
    pause.awaiting_input = true;
    page.events[0].at_ms = 1_760_000_000_000;
    page.events[0].text = "Run #1 started.".into();
    page.report = Some("# Run 1 Report\n\nChecked 12 modules.".into());
    page.resume.allowed = true;
    page.resume.refusal = None;
    page.resume.message_required = true;
    page
}

pub(super) fn golden() -> Value {
    let store = store();
    let history = store.loop_runs_page("user-1", "loop-1", None, 50).unwrap();
    json!({ "LoopRunDetail": page(&store), "LoopRunListPage": history })
}
