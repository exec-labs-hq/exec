//! A world for the engine tests: one person, one project, a controllable clock,
//! and a session service over a fake machine.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::sessions::fake_effects::FakeEffects;
use exec_domain::sessions::service::SessionService;
use exec_domain::store::Store;
use exec_domain::Clock;
use serde_json::Value;

use super::engine::Engine;

pub(super) const NOW: i64 = 1_700_000_000_000;

pub(super) struct TestClock(pub AtomicI64);

impl Clock for TestClock {
    fn now_millis(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
pub(super) struct Events(pub Mutex<Vec<String>>);

impl EventSink for Events {
    fn publish(&self, _: EventScope, event: &str, payload: Value) {
        self.0.lock().unwrap().push(format!("{event} {payload}"));
    }
}

pub(super) struct World {
    pub store: Arc<Store>,
    pub effects: Arc<FakeEffects>,
    pub sessions: Arc<SessionService>,
    pub engine: Engine,
    pub clock: Arc<TestClock>,
    pub events: Arc<Events>,
}

/// A frozen launch for a Loop that starts a fresh work tree.
pub(super) fn spec_json(loop_id: &str, run_id: &str) -> String {
    use exec_domain::sessions::spec::{AgentStartSpec, Workspace};
    AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::New {
            title: "Nightly - Oct 5, 07:00".into(),
        },
        harness_id: "codex".into(),
        model_id: None,
        effort: None,
        prompt: "Your goal:\nKeep CI green.".into(),
        planning_request: None,
        requires: vec!["exec_mcp".into()],
        tags: vec![format!("loop:{loop_id}"), format!("run:{run_id}")],
        isolation: None,
    }
    .freeze()
    .unwrap()
    .json
}

/// Add a Loop with one queued Run, whose job is ready to claim.
pub(super) fn add_queued_run(store: &Store, number: usize) -> (String, String) {
    let (loop_id, run_id) = (format!("loop-{number}"), format!("run-{number}"));
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,time_limit_seconds,
                               harness_id,plan_policy,created_at_ms,updated_at_ms)
               VALUES('{loop_id}','user-1','','repo-1','slug-{number}','Nightly {number}','Keep CI green',7200,'codex','none',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms,
                              pursuit_id,pursuit_deadline_at_ms,start_spec_json,start_spec_sha256,start_attempt)
               VALUES('{run_id}','{loop_id}',1,'user-1','','repo-1',1,'manual','queued','b',60,1,{number},1,
                      '{run_id}',{},'{}','{}',0);
             INSERT INTO run_jobs(run_id,state,created_at_ms,updated_at_ms,not_before_ms) VALUES('{run_id}','queued',1,1,0);",
            NOW + 7_200_000,
            spec_json(&loop_id, &run_id).replace('\'', "''"),
            "a".repeat(64),
        ))
        .unwrap();
    (loop_id, run_id)
}

pub(super) fn world() -> World {
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);",
        )
        .unwrap();
    let effects = Arc::new(FakeEffects::new(store.clone(), NOW));
    let sessions = Arc::new(SessionService::new(store.clone(), effects.clone()));
    let clock = Arc::new(TestClock(AtomicI64::new(NOW)));
    let events = Arc::new(Events::default());
    let engine = Engine {
        store: store.clone(),
        health_cursor: std::sync::Mutex::default(),
        archive: Arc::new(super::achieved_archive::NoArchive),
        sessions: sessions.clone(),
        effects: effects.clone(),
        events: events.clone(),
        clock: clock.clone(),
        home: None,
    };
    World {
        store,
        effects,
        sessions,
        engine,
        clock,
        events,
    }
}

impl World {
    pub(super) fn run_text(&self, run_id: &str, columns: &str) -> String {
        self.store
            .lock_connection()
            .unwrap()
            .query_row(
                &format!("SELECT CAST(({columns}) AS TEXT) FROM runs WHERE id='{run_id}'"),
                [],
                |row| row.get(0),
            )
            .unwrap()
    }

    pub(super) fn advance(&self, millis: i64) {
        self.clock.0.fetch_add(millis, Ordering::SeqCst);
        self.effects.clock.fetch_add(millis, Ordering::SeqCst);
    }
}
