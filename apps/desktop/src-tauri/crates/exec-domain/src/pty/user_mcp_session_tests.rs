//! Actual owned fixture processes exercise fresh and redeemed terminal launches without a vendor.
use super::*;
use crate::execution_context::PrincipalProvider;
use crate::terminal_agents::TerminalAgentService;
use crate::{SystemClock, VerifiedPrincipal};
use std::os::unix::fs::PermissionsExt;

struct NoPrincipal;
impl PrincipalProvider for NoPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        None
    }
}
#[derive(Default)]
struct Output(Mutex<Vec<u8>>);
impl EventSink for Output {
    fn publish(&self, _: EventScope, event: &str, payload: serde_json::Value) {
        if event.starts_with("pty-data-") {
            self.0
                .lock()
                .unwrap()
                .extend(STANDARD.decode(payload.as_str().unwrap()).unwrap());
        }
    }
}
struct Fixture {
    _root: tempfile::TempDir,
    store: Arc<Store>,
    agents: Arc<TerminalAgentService>,
    manager: Arc<PtyManager>,
    context: Arc<AppContext>,
    output: Arc<Output>,
}
impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let program = root.path().join("fixture-vendor");
        std::fs::write(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\"\nprintf '%s\\n' __ARGV_END__\nsleep 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let store = Arc::new(fixture());
        let mut thread = store.thread("user-1", "thread-1").unwrap().unwrap();
        thread.worktree_path = root.path().to_string_lossy().into_owned();
        store.upsert_thread("user-1", &thread).unwrap();
        store
            .set_harness_enabled("user-1", "copilot", true, 1)
            .unwrap();
        store
            .set_harness_executable_path("user-1", "copilot", Some(program.to_str().unwrap()), 1)
            .unwrap();
        store
            .set_harness_executable_path("user-1", "droid", Some(program.to_str().unwrap()), 1)
            .unwrap();
        let output = Arc::new(Output::default());
        let context = Arc::new(AppContext::new(
            Arc::new(NoPrincipal),
            output.clone(),
            Arc::new(SystemClock),
        ));
        Self {
            _root: root,
            store,
            agents: TerminalAgentService::new(),
            manager: PtyManager::new(),
            context,
            output,
        }
    }
    async fn argv(&self) -> Vec<String> {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let output = String::from_utf8(self.output.0.lock().unwrap().clone()).unwrap();
                if output.contains("__ARGV_END__") {
                    return output
                        .lines()
                        .take_while(|line| *line != "__ARGV_END__")
                        .map(str::to_string)
                        .collect();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("bounded fixture output")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.manager.close_all();
    }
}

#[tokio::test]
async fn terminal_user_mcp_fresh_and_resume_use_current_native_settings_and_tickets_keep_no_secrets(
) {
    for (resume, native) in [(true, true), (true, false), (false, true)] {
        let fixture = Fixture::new();
        let secrets = Arc::new(Secrets {
            reads: AtomicUsize::new(0),
            stale: None,
        });
        let capability = native.then(|| TerminalUserMcp::new(secrets.clone(), || true));
        let owner = SubscriberId::from_authorized_host_id("fixture-window".into());
        if resume {
            let sessions = crate::agent_sessions::AgentSessionService::new();
            let launch = fixture
                .agents
                .resolve_managed_session_resume_launch(
                    &fixture.store,
                    "user-1",
                    "copilot",
                    "session-1",
                    None,
                )
                .unwrap();
            let ticket =
                sessions
                    .tickets
                    .issue("user-1", "thread-1", "copilot", "session-1", launch);
            operations::sessions::create_agent_session(
                fixture.context.clone(),
                "user-1".into(),
                owner,
                "terminal-1".into(),
                ticket.ticket_id.clone(),
                80,
                24,
                fixture.manager.clone(),
                fixture.store.clone(),
                sessions,
                capability,
            )
            .await
            .unwrap();
            assert!(!format!("{ticket:?}").contains("private-env-marker"));
        } else {
            operations::sessions::create_agent(
                fixture.context.clone(),
                "user-1".into(),
                owner,
                "terminal-1".into(),
                "thread-1".into(),
                "terminal:curated:droid".into(),
                80,
                24,
                None,
                fixture.manager.clone(),
                fixture.store.clone(),
                fixture.agents.clone(),
                capability,
            )
            .await
            .unwrap();
        }
        let argv = fixture.argv().await;
        let expects_overlay = resume && native;
        assert_eq!(
            argv.iter().any(|arg| arg == "--additional-mcp-config"),
            expects_overlay
        );
        assert!(!argv.join(" ").contains("private-env-marker"));
        assert!(!argv.join(" ").contains("private-header-marker"));
        assert_eq!(
            secrets.reads.load(Ordering::SeqCst),
            usize::from(expects_overlay)
        );
        if expects_overlay {
            let index = argv
                .iter()
                .position(|arg| arg == "--additional-mcp-config")
                .unwrap();
            let overlay: serde_json::Value = serde_json::from_str(&argv[index + 1]).unwrap();
            assert_eq!(overlay["mcpServers"]["localtools"]["type"], "local");
            assert_eq!(overlay["mcpServers"]["remotetools"]["type"], "http");
            assert!(overlay["mcpServers"]["localtools"]["env"]["TOKEN"]
                .as_str()
                .unwrap()
                .starts_with("${EXEC_USER_MCP_"));
        }
    }
}
