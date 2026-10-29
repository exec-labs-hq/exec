use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_mcp_hub::{Hub, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::json;

use super::{AppChannel, AppTools};
use crate::wire::ServerTransportFrame;

/// [S9 provider] `AppTools::new` now receives the existing account authority (contracts 12.1). These ordinary-provider
/// tests have no signed-in account, which is exactly the legacy/unknown-session case they already exercise.
struct Accounts;

impl AuthSessionPort for Accounts {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        Ok(None)
    }
}

#[derive(Default)]
struct Channel {
    sent: Mutex<Vec<ServerTransportFrame>>,
    full: AtomicBool,
}

impl AppChannel for Channel {
    fn send(&self, frame: ServerTransportFrame) -> bool {
        if self.full.load(Ordering::Acquire) {
            return false;
        }
        self.sent.lock().unwrap().push(frame);
        true
    }

    fn send_session_ended(&self, session: String) -> bool {
        self.sent
            .lock()
            .unwrap()
            .push(ServerTransportFrame::ToolSessionEnded { session });
        true
    }
}

impl Channel {
    /// Wait for the next ToolCall and return its id.
    fn next_call(&self) -> String {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(5) {
            if let Some(ServerTransportFrame::ToolCall { call_id, .. }) =
                self.sent.lock().unwrap().pop()
            {
                return call_id;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("no tool call was sent");
    }
}

fn catalog() -> Vec<ToolDescriptor> {
    vec![ToolDescriptor {
        name: "browser_read".into(),
        title: None,
        description: "Read the page.".into(),
        input_schema: json!({ "type": "object" }),
        effect: Effect::Read,
        scope: None,
        timeout_ms: None,
        max_in_flight: None,
        class: ToolClass::Call,
    }]
}

fn attached(connection_id: &str) -> (Arc<Hub>, Arc<AppTools>, Arc<Channel>) {
    let hub = Hub::new();
    let tools = AppTools::new(hub.clone(), Arc::new(Accounts));
    let channel = Arc::new(Channel::default());
    tools.attach(
        connection_id,
        channel.clone(),
        catalog(),
        Some("Use the browser.".into()),
    );
    (hub, tools, channel)
}

fn provider(tools: &AppTools) -> Arc<dyn Provider> {
    tools
        .current
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .registered
        .clone()
}

fn call_in_background(
    provider: Arc<dyn Provider>,
    timeout: Duration,
) -> thread::JoinHandle<ToolOutcome> {
    thread::spawn(move || {
        provider.call(ToolCall {
            call_id: "call-1".into(),
            session: "session-1".into(),
            tool: "browser_read".into(),
            principal: Principal::LocalUser,
            arguments: json!({}),
            deadline: Instant::now() + timeout,
        })
    })
}

#[test]
fn a_call_goes_to_the_app_and_its_result_comes_back() {
    let (hub, tools, channel) = attached("conn-1");
    assert!(hub.registry().has_provider("app"));
    let call = call_in_background(provider(&tools), Duration::from_secs(5));
    let call_id = channel.next_call();
    tools.settle("conn-1", &call_id, Ok(json!({ "title": "Example" }).into()));
    assert_eq!(
        call.join().unwrap(),
        Ok(json!({ "title": "Example" }).into())
    );
}

#[test]
fn the_app_leaving_fails_its_calls_and_removes_its_tools() {
    let (hub, tools, channel) = attached("conn-1");
    let call = call_in_background(provider(&tools), Duration::from_secs(5));
    channel.next_call();
    tools.detach("conn-1");
    let error = call.join().unwrap().unwrap_err();
    assert_eq!(error.code, ErrorCode::ProviderUnavailable);
    assert!(!hub.registry().has_provider("app"));
}

#[test]
fn a_new_connection_replaces_the_old_one_and_old_replies_are_ignored() {
    let (hub, tools, old_channel) = attached("conn-1");
    let old_call = call_in_background(provider(&tools), Duration::from_secs(5));
    let old_id = old_channel.next_call();
    tools.attach("conn-2", Arc::new(Channel::default()), catalog(), None);
    assert_eq!(
        old_call.join().unwrap().unwrap_err().code,
        ErrorCode::ProviderUnavailable
    );
    tools.settle("conn-1", &old_id, Ok(json!({}).into()));
    tools.detach("conn-1");
    assert!(
        hub.registry().has_provider("app"),
        "a stale detach keeps the new app"
    );
    tools.detach("conn-2");
    assert!(!hub.registry().has_provider("app"));
}

#[test]
fn a_full_queue_is_busy_and_a_silent_app_times_out() {
    let (_hub, tools, channel) = attached("conn-1");
    channel.full.store(true, Ordering::Release);
    let busy = call_in_background(provider(&tools), Duration::from_secs(5));
    assert_eq!(busy.join().unwrap().unwrap_err().code, ErrorCode::Busy);
    channel.full.store(false, Ordering::Release);
    let silent = call_in_background(provider(&tools), Duration::from_millis(50));
    assert_eq!(silent.join().unwrap().unwrap_err().code, ErrorCode::Timeout);
}

#[test]
fn a_terminal_session_end_is_not_dropped_by_a_full_ordinary_app_queue() {
    let (_hub, tools, channel) = attached("conn-1");
    channel.full.store(true, Ordering::Release);

    provider(&tools).session_ended("session-1");

    let sent = channel.sent.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert!(matches!(
        sent.as_slice(),
        [ServerTransportFrame::ToolSessionEnded { session }] if session == "session-1"
    ));
}

#[test]
fn an_oversized_catalog_is_refused() {
    let hub = Hub::new();
    let tools = AppTools::new(hub.clone(), Arc::new(Accounts));
    let many = (0..200)
        .map(|index| ToolDescriptor {
            name: format!("tool_{index}"),
            ..catalog().remove(0)
        })
        .collect();
    tools.attach("conn-1", Arc::new(Channel::default()), many, None);
    assert!(!hub.registry().has_provider("app"));
}
