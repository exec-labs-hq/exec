//! Shared fixtures for the session worker tests.

use std::sync::Arc;

use super::fake_effects::FakeEffects;
use super::spec::{AgentStartSpec, Workspace};
use super::worker::{run_start, CancelToken, StartOutcome};
use crate::store::sessions::{AcceptOutcome, NewStart, StartRequest};
use crate::store::Store;

pub(super) const NOW: i64 = 1_700_000_000_000;
pub(super) const KEY: &str = "loop-run:run-1:1";

pub(super) fn store() -> Arc<Store> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
               VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','preparing','b',60,1,1,1,'run-1');",
        )
        .unwrap();
    store
}

pub(super) fn spec(workspace: Workspace, planning: bool) -> AgentStartSpec {
    AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace,
        harness_id: "codex".into(),
        model_id: Some("gpt".into()),
        effort: Some("high".into()),
        prompt: "Keep CI green.".into(),
        planning_request: planning.then(|| "Keep CI green.".to_string()),
        requires: vec!["exec_mcp".into()],
        tags: vec!["loop:loop-1".into(), "run:run-1".into()],
        isolation: None,
    }
}

pub(super) fn new_workspace() -> Workspace {
    Workspace::New {
        title: "Nightly - Oct 5, 07:00".into(),
    }
}

pub(super) fn accept(store: &Store, key: &str, spec: &AgentStartSpec) -> StartRequest {
    let frozen = spec.freeze().unwrap();
    match store
        .accept_start(&NewStart {
            idempotency_key: key,
            user_id: "user-1",
            spec_json: &frozen.json,
            spec_sha256: &frozen.sha256,
            deadline_at_ms: NOW + 3_600_000,
            now_ms: NOW,
        })
        .unwrap()
    {
        AcceptOutcome::Created(request) | AcceptOutcome::Replay(request) => request,
        other => panic!("not accepted: {other:?}"),
    }
}

pub(super) fn run(store: &Store, effects: &FakeEffects, now: i64) -> StartOutcome {
    let (request, epoch) = store
        .claim_next_start(now)
        .unwrap()
        .expect("a claimable start");
    run_start(store, effects, request, epoch, &CancelToken::default())
}

pub(super) fn row(store: &Store) -> StartRequest {
    store.start_request(KEY).unwrap().unwrap()
}
