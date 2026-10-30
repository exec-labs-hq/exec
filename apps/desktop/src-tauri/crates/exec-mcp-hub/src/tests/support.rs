//! A test provider and an agent that drives a session over a socket pair.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use exec_mcp_protocol::tool::{
    Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError, ToolOutcome,
};
use serde_json::{json, Value};

use crate::{Hub, Principal, Provider, ToolCall};

type StartedSession = (String, Option<String>, Option<String>);

#[derive(Default)]
pub(super) struct StartedSessions {
    entries: Mutex<Vec<StartedSession>>,
    ready: Condvar,
}

impl StartedSessions {
    pub(super) fn record(&self, session: StartedSession) {
        self.entries.lock().unwrap().push(session);
        self.ready.notify_all();
    }

    pub(super) fn first(&self) -> StartedSession {
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut entries = self.entries.lock().unwrap();
        while entries.is_empty() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let (next, timeout) = self.ready.wait_timeout(entries, remaining).unwrap();
            entries = next;
            assert!(
                !timeout.timed_out() || !entries.is_empty(),
                "provider did not receive session_started within one second"
            );
        }
        entries[0].clone()
    }
}

#[derive(Default)]
pub(super) struct TestProvider {
    pub(super) cancelled: Mutex<Vec<String>>,
    pub(super) calls: AtomicUsize,
    pub(super) ended: Mutex<Vec<String>>,
    pub(super) started: StartedSessions,
}

pub(super) fn tool(
    name: &str,
    timeout_ms: Option<u64>,
    max_in_flight: Option<u32>,
) -> ToolDescriptor {
    ToolDescriptor {
        name: name.into(),
        title: None,
        description: format!("The {name} test tool."),
        input_schema: json!({ "type": "object" }),
        effect: Effect::Read,
        scope: None,
        timeout_ms,
        max_in_flight,
        class: ToolClass::Call,
    }
}

impl Provider for TestProvider {
    fn id(&self) -> &str {
        "test"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![
            tool("test_echo", None, None),
            tool("test_slow", Some(300), None),
            tool("test_panic", None, None),
            tool("test_single", Some(2_000), Some(1)),
            tool("test_session", None, None),
        ]
    }

    fn instructions(&self) -> Option<String> {
        Some("Test guidance.".into())
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.calls.fetch_add(1, Ordering::SeqCst);
        match call.tool.as_str() {
            "test_echo" => Ok(call.arguments.into()),
            "test_session" => Ok(json!({ "session": call.session }).into()),
            "test_slow" | "test_single" => {
                thread::sleep(Duration::from_millis(600));
                Ok(json!({ "slow": true }).into())
            }
            "test_panic" => panic!("provider bug"),
            _ => Err(ToolError::new(ErrorCode::NotFound, "no such tool")),
        }
    }

    fn cancel(&self, call_id: &str) {
        self.cancelled.lock().unwrap().push(call_id.to_owned());
    }

    fn session_started(
        &self,
        session: &str,
        project_id: Option<&str>,
        workspace_path: Option<&str>,
        _harness_id: Option<&str>,
    ) {
        self.started.record((
            session.to_owned(),
            project_id.map(str::to_owned),
            workspace_path.map(str::to_owned),
        ));
    }

    fn session_ended(&self, session: &str) {
        self.ended.lock().unwrap().push(session.to_owned());
    }
}

pub(super) struct Agent {
    input: BufReader<UnixStream>,
    pub(super) output: UnixStream,
}

impl Agent {
    pub(super) fn connect(hub: &Arc<Hub>) -> Self {
        let (agent, server) = UnixStream::pair().unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let hub = hub.clone();
        thread::spawn(move || {
            let reader = server.try_clone().unwrap();
            let closer = server.try_clone().unwrap();
            let close = move || {
                let _ = closer.shutdown(std::net::Shutdown::Both);
            };
            let _ = hub.serve(reader, server, close, Principal::LocalUser, &|| false);
        });
        agent
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        Self {
            input: BufReader::new(agent.try_clone().unwrap()),
            output: agent,
        }
    }

    pub(super) fn send(&mut self, message: Value) {
        let mut line = serde_json::to_vec(&message).unwrap();
        line.push(b'\n');
        self.output.write_all(&line).unwrap();
    }

    pub(super) fn receive(&mut self) -> Value {
        let mut line = String::new();
        self.input.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap_or(Value::Null)
    }

    pub(super) fn ready(hub: &Arc<Hub>) -> Self {
        let mut agent = Self::connect(hub);
        agent.send(json!({"t":"hello","v":1}));
        assert_eq!(agent.receive(), json!({"t":"welcome","v":1}));
        agent.send(json!({"jsonrpc":"2.0","id":0,"method":"initialize",
            "params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}));
        let init = agent.receive();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        agent
    }

    pub(super) fn call(&mut self, id: u64, name: &str, arguments: Value) {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
            "params":{"name":name,"arguments":arguments}}));
    }
}

pub(super) fn hub_with_provider() -> (Arc<Hub>, Arc<TestProvider>) {
    let hub = Hub::new();
    let provider = Arc::new(TestProvider::default());
    hub.registry().register(provider.clone()).unwrap();
    (hub, provider)
}
