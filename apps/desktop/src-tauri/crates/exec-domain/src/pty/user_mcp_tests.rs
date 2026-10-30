use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
const AGENT: &str = "terminal:curated:copilot";
struct Secrets {
    reads: AtomicUsize,
    stale: Option<Arc<AtomicBool>>,
}
impl HarnessSecrets for Secrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        if let Some(live) = &self.stale {
            live.store(false, Ordering::SeqCst);
        }
        Ok(Some(serde_json::json!({"revision":1,"servers":[{"id":"local","name":"localtools","harness_id":AGENT,"enabled":true,"type":"stdio","command":"tool","args":["literal-arg"],"url":null,"env":{"TOKEN":"private-env-marker"},"headers":{}},{"id":"remote","name":"remotetools","harness_id":AGENT,"enabled":true,"type":"http","command":null,"args":[],"url":"https://example.com/mcp","env":{},"headers":{"Authorization":"private-header-marker"}}]}).to_string()))
    }
}
fn fixture() -> Store {
    crate::store::tests::store_with_conversation()
}
fn launch() -> PtyLaunch {
    PtyLaunch::agent(
        "/bin/vendor".into(),
        vec!["--resume".into(), "session-1".into()],
    )
}
#[test]
fn terminal_user_mcp_copilot_overlay_keeps_credentials_out_of_argv() {
    let secrets = Arc::new(Secrets {
        reads: AtomicUsize::new(0),
        stale: None,
    });
    let capability = TerminalUserMcp::new(secrets.clone(), || true);
    let result = capability
        .apply(
            launch(),
            &fixture(),
            "user-1",
            "thread-1",
            "terminal-1",
            AGENT,
        )
        .unwrap();
    let PtyLaunch::Agent {
        args, extra_env, ..
    } = result
    else {
        panic!("agent launch");
    };
    assert!(args.iter().any(|arg| arg == "--additional-mcp-config"));
    let argv = serde_json::to_string(&args).unwrap();
    assert!(!argv.contains("private-env-marker"));
    assert!(!argv.contains("private-header-marker"));
    assert!(extra_env
        .iter()
        .any(|(_, value)| value == "private-env-marker"));
    assert!(extra_env
        .iter()
        .any(|(_, value)| value == "private-header-marker"));
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 1);
}
#[test]
fn terminal_user_mcp_revalidates_native_authority_before_and_after_read() {
    for initially_live in [false, true] {
        let live = Arc::new(AtomicBool::new(initially_live));
        let secrets = Arc::new(Secrets {
            reads: AtomicUsize::new(0),
            stale: Some(live.clone()),
        });
        let capability = TerminalUserMcp::new(secrets.clone(), move || live.load(Ordering::SeqCst));
        assert!(capability
            .apply(
                launch(),
                &fixture(),
                "user-1",
                "thread-1",
                "terminal-1",
                AGENT
            )
            .is_err());
        assert_eq!(
            secrets.reads.load(Ordering::SeqCst),
            usize::from(initially_live)
        );
    }
}
#[test]
fn terminal_user_mcp_unsupported_agents_and_shells_do_not_read_registry() {
    let secrets = Arc::new(Secrets {
        reads: AtomicUsize::new(0),
        stale: None,
    });
    let capability = TerminalUserMcp::new(secrets.clone(), || false);
    assert!(capability
        .apply(
            launch(),
            &fixture(),
            "user-1",
            "thread-1",
            "terminal-1",
            "terminal:curated:codex"
        )
        .is_ok());
    assert!(capability
        .apply(
            PtyLaunch::Shell,
            &fixture(),
            "user-1",
            "thread-1",
            "terminal-1",
            AGENT
        )
        .is_ok());
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 0);
}

#[test]
fn terminal_user_mcp_refuses_worker_provenance_before_reading_credentials() {
    let fixture = crate::store::orchestration::message_fixture::swarm();
    fixture.store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,terminal_slot_id,state,may_have_mutated,started_at_ms)
         VALUES(?1,1,0,'terminal',?2,'terminal-1','running',0,1)", [&fixture.a.id, AGENT]).unwrap();
    let secrets = Arc::new(Secrets {
        reads: AtomicUsize::new(0),
        stale: None,
    });
    let capability = TerminalUserMcp::new(secrets.clone(), || true);
    assert!(capability
        .apply(
            launch(),
            &fixture.store,
            "user-1",
            "thread-1",
            "terminal-1",
            AGENT
        )
        .is_err());
    assert_eq!(secrets.reads.load(Ordering::SeqCst), 0);
}
#[cfg(unix)]
#[path = "user_mcp_session_tests.rs"]
mod session_tests;
#[test]
fn terminal_user_mcp_refuses_overlay_growth_beyond_argument_budget() {
    let variables: BTreeMap<_, _> = (0..64).map(|i| (format!("KEY_{i}"), "")).collect();
    let descriptors: Vec<_> = (0..16).map(|i| serde_json::json!({"type":"stdio","name":format!("server{i}"),"command":"tool","args":[],"env":variables})).collect();
    let raw = serde_json::to_string(&descriptors).unwrap();
    assert!(raw.len() < 65_536);
    assert!(overlay(&raw).is_err());
}
