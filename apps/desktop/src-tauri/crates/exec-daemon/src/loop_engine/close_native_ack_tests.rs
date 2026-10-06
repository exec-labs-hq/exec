//! A real host acknowledgement survives a later conversation metadata failure.
use super::effects::DaemonSessionEffects;
use super::test_support::{add_queued_run, world, World, NOW};
use exec_domain::harness_host::bridge::{
    EventObserver, HarnessHostBridge, HarnessHostLaunchConfig, ObserveError,
};
use exec_domain::harness_host::protocol::{
    HarnessContentRequest, HarnessContentResponse, HarnessEventEnvelope, HarnessFailure,
    HARNESS_PROTOCOL_VERSION,
};
use exec_domain::harness_host::runtime::{HarnessHostRuntime, RuntimeState};
use exec_domain::loops::verdict::Verdict;
use exec_domain::operation::process::ChildProcessRegistry;
use exec_domain::sessions::{effects::SessionEffects, service::SessionService};
use exec_domain::store::{ledger::QuarantineDiagnostic, loops::ReportRequest};
use std::sync::Arc;

struct ResponseOnly;
impl EventObserver for ResponseOnly {
    fn observe(&self, _: HarnessEventEnvelope) -> Result<(), ObserveError> {
        panic!("the close fixture emits responses only")
    }
    fn reject(&self, reason: String) {
        panic!("invalid close fixture frame: {reason}")
    }
    fn quarantine(
        &self,
        _: &str,
        _: Option<&str>,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the close fixture never quarantines")
    }
    fn fail_turn(
        &self,
        _: &str,
        _: Option<&str>,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the close fixture never fails a turn")
    }
    fn begin_reconcile_turn(&self, _: &str, _: &str) -> Result<bool, ObserveError> {
        panic!("the close fixture never reconciles")
    }
    fn finish_reconcile_turn(
        &self,
        _: &str,
        _: &str,
        _: bool,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the close fixture never reconciles")
    }
    fn disconnected(&self) {}
    fn epoch_failed(&self, _: Vec<(String, String)>, _: &'static str) {
        panic!("the close fixture has no active turns")
    }
    fn content_request(
        &self,
        _: HarnessContentRequest,
    ) -> Result<HarnessContentResponse, HarnessFailure> {
        panic!("the close fixture never requests content")
    }
}

fn achieved() -> World {
    let world = world();
    add_queued_run(&world.store, 1);
    world.engine.pass();
    assert!(world.sessions.run_one_start());
    world.engine.pass();
    world
        .store
        .report_loop_run(&ReportRequest {
            user_id: "user-1",
            run_id: "run-1",
            status: Verdict::Achieved,
            summary: "Verified result.",
            report: Some("# Saved result"),
            now_ms: NOW,
            home: None,
        })
        .unwrap();
    world.engine.pass();
    world
}

struct Fixture {
    world: World,
    effects: Arc<DaemonSessionEffects>,
    bridge: Arc<HarnessHostBridge>,
    conversation: String,
    home: tempfile::TempDir,
    _runtime: tokio::runtime::Runtime,
}

impl Fixture {
    fn new() -> Self {
        use std::os::unix::fs::PermissionsExt;
        let world = achieved();
        let conversation = world.run_text("run-1", "parent_conversation_id");
        assert!(world
            .store
            .pending_owned_conversation_stop("user-1", &conversation)
            .unwrap());
        let home = tempfile::tempdir().unwrap();
        let core = home.path().join("core");
        let program = core.join("node_modules/.bin/tsx");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        let source = format!(
            r##"#!/usr/bin/env node
const fs = require('node:fs');
const rl = require('node:readline').createInterface({{ input: process.stdin }});
rl.on('line', line => {{
  const msg = JSON.parse(line);
  if (msg.t === 'hello') {{
    console.log(JSON.stringify({{ t: 'ready', v: {HARNESS_PROTOCOL_VERSION}, hostVersion: 'fixture', packs: [] }}));
  }} else if (msg.t === 'shutdown') {{
    rl.close();
    process.exit(0);
  }} else if (msg.t === 'request' && msg.payload.op === 'session.close') {{
    fs.appendFileSync('closes.jsonl', JSON.stringify(msg.payload) + '\n');
    console.log(JSON.stringify({{ t: 'response', id: msg.id, ok: true,
      payload: {{ op: 'acknowledged', sessionId: msg.payload.sessionId }} }}));
  }} else {{
    process.exit(2);
  }}
}});
"##
        );
        std::fs::write(&program, &source).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        // The same fixture works when CI selects a bundled Node executable.
        let bundled_entry = core.join("dist/harness-host/main.js");
        std::fs::create_dir_all(bundled_entry.parent().unwrap()).unwrap();
        std::fs::write(bundled_entry, source).unwrap();
        let bridge = Arc::new(
            HarnessHostBridge::spawn(
                &core,
                ChildProcessRegistry::new(),
                Arc::new(ResponseOnly),
                HarnessHostLaunchConfig::default(),
            )
            .unwrap(),
        );
        let harness = Arc::new(HarnessHostRuntime::new(
            world.store.clone(),
            home.path().join("data"),
            None,
            "test".into(),
        ));
        *harness.state.lock().unwrap() = RuntimeState::Running {
            user_id: "user-1".into(),
            bridge: bridge.clone(),
        };
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        let effects = Arc::new(DaemonSessionEffects {
            accounts: crate::accounts::AccountAuthority::fixture(world.store.clone()),
            store: world.store.clone(),
            harness,
            tasks: Arc::new(
                exec_domain::tasks::TaskService::new(home.path().join("tasks")).unwrap(),
            ),
            runtime: runtime.handle().clone(),
            roots: exec_domain::paths::VisibleRoots::from_home(home.path()),
            clock: Arc::new(exec_domain::SystemClock),
        });
        world.store.lock_connection().unwrap().execute_batch(
            "CREATE TRIGGER fail_conversation_close BEFORE UPDATE OF state ON conversations
             WHEN NEW.state='closed' BEGIN SELECT RAISE(ABORT,'fixture conversation failure'); END;"
        ).unwrap();
        Self {
            world,
            effects,
            bridge,
            conversation,
            home,
            _runtime: runtime,
        }
    }

    fn assert_one_exact_close(&self) {
        let text = std::fs::read_to_string(self.home.path().join("core/closes.jsonl")).unwrap();
        let rows: Vec<serde_json::Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            rows,
            vec![serde_json::json!({ "op": "session.close", "sessionId": self.conversation })]
        );
        assert_eq!(self.bridge.counters().frames_rejected, 0);
        assert_eq!(self.bridge.counters().responses_unmatched, 0);
    }

    fn assert_pending_without_cleanup_fact(&self) {
        assert!(self
            .world
            .store
            .start_request("loop-run:run-1:1")
            .unwrap()
            .unwrap()
            .closed_at_ms
            .is_none());
        let connection = self.world.store.lock_connection().unwrap();
        let facts: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_run_events WHERE run_id='run-1' AND code='close_failed'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let notices: i64 = connection.query_row(
            "SELECT COUNT(*) FROM notifications WHERE user_id='user-1' AND reason_code='close_failed'", [], |row| row.get(0)
        ).unwrap();
        assert_eq!(
            (facts, notices),
            (0, 0),
            "database finalization failure is not native close failure"
        );
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.bridge.shutdown();
    }
}

#[test]
fn real_native_ack_is_returned_before_conversation_metadata_completion() {
    let fixture = Fixture::new();
    let result = fixture
        .effects
        .close_conversation("user-1", &fixture.conversation);
    fixture.assert_one_exact_close();
    assert!(
        result.is_ok(),
        "a validated native acknowledgement survives database failure: {result:?}"
    );
    fixture.assert_pending_without_cleanup_fact();
}

#[test]
fn real_native_ack_is_not_repeated_when_conversation_finalization_retries() {
    let fixture = Fixture::new();
    let sessions = SessionService::new(fixture.world.store.clone(), fixture.effects.clone());
    let columns = "phase||'|'||outcome||'|'||verdict||'|'||verdict_summary||'|'||ended_at_ms";
    let saved = fixture.world.run_text("run-1", columns);
    for _ in 0..6 {
        assert!(sessions.run_stops_checked().is_err());
    }
    fixture.assert_one_exact_close();
    fixture.assert_pending_without_cleanup_fact();
    assert_eq!(fixture.world.run_text("run-1", columns), saved);
    assert_eq!(
        fixture
            .world
            .store
            .loop_run_page("user-1", "loop-1", "run-1", NOW)
            .unwrap()
            .unwrap()
            .report
            .as_deref(),
        Some("# Saved result")
    );
    fixture
        .world
        .store
        .lock_connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_conversation_close")
        .unwrap();
    assert!(sessions.run_stops_checked().unwrap());
    fixture.assert_one_exact_close();
    assert!(fixture
        .world
        .store
        .start_request("loop-run:run-1:1")
        .unwrap()
        .unwrap()
        .closed_at_ms
        .is_some());
    let connection = fixture.world.store.lock_connection().unwrap();
    let closed: bool = connection
        .query_row(
            "SELECT state='closed' FROM conversations WHERE id=?1",
            [&fixture.conversation],
            |row| row.get(0),
        )
        .unwrap();
    assert!(closed);
}
