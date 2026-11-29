//! Manual real-vendor proof. Uses disposable roots and memory authority.
//! Never serve the shared socket or register vendor configuration. Run this
//! ignored test alone with --test-threads=1 and an outer 240s timeout.
mod fixture;
use super::effects::DaemonSessionEffects;
use super::engine::Engine;
use crate::dispatch::{dispatch_unary, RequestContext};
use exec_domain::event_sink::EventSink;
use exec_domain::sessions::service::SessionService;
use exec_domain::VerifiedPrincipal;
use fixture::{fixture, LOOP, USER};
use serde_json::json;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
const WAIT: Duration = Duration::from_secs(180);

#[test]
#[ignore = "requires an installed authenticated Codex CLI; explicit disposable real-agent gate"]
fn a_real_codex_loop_launches_reports_and_settles() {
    let (fixture, audit, summary) = fixture();
    let services = &fixture.daemon.services;
    let context = RequestContext {
        principal: VerifiedPrincipal {
            user_id: USER.into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "real-agent-test".into(),
        control: None,
    };
    let receipt = dispatch_unary(
        services,
        &context,
        "loop_run_start",
        json!({"loop_id":LOOP,"request_id":"real-proof-1"}),
    )
    .unwrap();
    assert_eq!(receipt["admitted"], true);
    let run = receipt["runId"].as_str().unwrap();
    let effects = Arc::new(DaemonSessionEffects {
        store: services.store.clone(),
        accounts: services.accounts.clone(),
        harness: services.harness.clone(),
        sandbox: services.sandbox.clone(),
        tasks: services.tasks.clone(),
        runtime: services.runtime.clone(),
        roots: services.visible_roots.clone(),
        clock: services.clock.clone(),
    });
    let sessions = Arc::new(SessionService::new(services.store.clone(), effects.clone()));
    let engine = Engine {
        store: services.store.clone(),
        health_cursor: std::sync::Mutex::default(),
        archive: Arc::new(super::achieved_archive::NoArchive),
        sessions: sessions.clone(),
        effects,
        events: services.events.clone() as Arc<dyn EventSink>,
        clock: services.clock.clone(),
        home: None,
    };
    engine.pass();
    let starter = sessions.clone();
    let (sent, done) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = sent.send(starter.run_one_start());
    });
    let deadline = Instant::now() + WAIT;
    let mut settled = false;
    while Instant::now() < deadline {
        engine.pass();
        let page = services
            .store
            .loop_run_page(USER, LOOP, run, services.now_ms())
            .unwrap()
            .unwrap();
        if page.run.phase == "settled" {
            settled = true;
            assert!(
                page.pause.is_none(),
                "real vendor paused: {:?}",
                page.pause.map(|p| p.code)
            );
            assert!(page
                .report
                .as_deref()
                .is_some_and(|text| text.contains("# Real Codex")));
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    assert!(settled, "real Codex did not report within 180 seconds");
    assert!(
        done.recv_timeout(Duration::from_secs(5)).unwrap(),
        "real start did not deliver its prompt"
    );
    let calls = audit.calls.lock().unwrap().clone();
    let report = calls
        .iter()
        .position(|t| t == "loop_report")
        .expect("real agent called loop_report");
    assert!(
        calls
            .iter()
            .position(|t| t == "loop_status")
            .expect("real agent read status")
            < report
    );
    assert!(
        calls
            .iter()
            .position(|t| t == "loop_history")
            .expect("real agent read history")
            < report
    );
    let connection = services.store.lock_connection().unwrap();
    let (phase, verdict, actual_summary, native): (String, String, String, Option<String>) = connection.query_row(
        "SELECT r.phase,r.verdict,r.verdict_summary,c.native_session_id FROM runs r JOIN conversations c ON c.id=r.parent_conversation_id WHERE r.id=?1 AND c.harness_id='codex'", [run], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).unwrap();
    assert_eq!(
        (phase.as_str(), verdict.as_str(), actual_summary.as_str()),
        ("settled", "achieved", summary.as_str())
    );
    assert!(
        native.is_some_and(|id| !id.is_empty()),
        "installed vendor session binding was not persisted"
    );
    let workspace: String = connection.query_row(
        "SELECT t.worktree_path FROM threads t JOIN runs r ON r.thread_id=t.id WHERE r.id=?1 AND t.loop_id=?2",
        [run, LOOP], |row| row.get(0),
    ).unwrap();
    assert!(std::path::Path::new(&workspace).starts_with(&services.visible_roots.worktrees));
    drop(connection);
    engine.pass();
    assert!(sessions.run_stops());
    let key = format!("loop-run:{run}:1");
    let request = services.store.start_request(&key).unwrap().unwrap();
    assert!(request.closed_at_ms.is_some());
    let binding = services
        .store
        .conversation_binding(USER, &request.conversation_id)
        .unwrap()
        .unwrap();
    assert_eq!(binding.state, "closed");
    let live: i64 = services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities WHERE revoked_at_ms IS NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        live, 0,
        "accepted report closes and revokes the real agent session"
    );
    let page = dispatch_unary(
        services,
        &context,
        "loop_run_get",
        json!({"loop_id":LOOP,"run_id":run}),
    )
    .unwrap();
    assert_eq!(page["run"]["phase"], "settled");
    assert!(page["report"]
        .as_str()
        .is_some_and(|report| report.contains("# Real Codex")));
    let notices = services
        .store
        .list_notifications(
            USER,
            "",
            exec_domain::store::notifications::InboxFilter::All,
            None,
            None,
        )
        .unwrap();
    let ready: Vec<_> = notices
        .iter()
        .filter(|notice| notice.subject_id == run && notice.kind == "loops.run.ready")
        .collect();
    assert_eq!(
        ready.len(),
        1,
        "real accepted report produces one durable inbox event"
    );
    assert!(
        exec_domain::store::notifications::DisplaySnapshot::from_saved(&ready[0].params).is_some()
    );
    assert!(
        matches!(services.store.resolve_notification_target(USER,&ready[0].id).unwrap(),
        exec_domain::store::notifications::NotificationTarget::LoopRun{ref loop_id,ref run_id} if loop_id==LOOP && run_id==run)
    );
    eprintln!("real-agent proof: codex native binding, status/history/report, achieved settlement, session close, capability revocation, typed Run page, one saved inbox event and owned notification target; disposable roots only");
}
