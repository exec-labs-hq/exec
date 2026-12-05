//! The stub against a real hub on a real socket, and with no hub at all.

use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use exec_mcp_hub::{Hub, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::{json, Value};

use crate::auto_launch::AutoLaunch;
use crate::mode::RelayMode;
use crate::relay::relay_with_launch;

mod launch;

struct Echo;

impl Provider for Echo {
    fn id(&self) -> &str {
        "echo"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        ["echo_now", "echo_slow"]
            .map(|name| ToolDescriptor {
                name: name.into(),
                title: None,
                description: "Echoes its arguments.".into(),
                input_schema: json!({ "type": "object" }),
                effect: Effect::Read,
                scope: None,
                timeout_ms: Some(5_000),
                max_in_flight: None,
                class: ToolClass::Call,
            })
            .to_vec()
    }
    fn instructions(&self) -> Option<String> {
        Some("Echo guidance.".into())
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        if call.tool == "echo_slow" {
            thread::sleep(Duration::from_secs(2));
        }
        Ok(call.arguments.into())
    }
}

/// A stand-in for execd: the real hub behind a real socket.
struct FakeExec {
    hub: Arc<Hub>,
    stop: Arc<AtomicBool>,
    sessions: Arc<Mutex<Vec<UnixStream>>>,
}

impl FakeExec {
    fn start(socket: &Path) -> Self {
        Self::start_hub(socket, Hub::new())
    }

    fn start_hub(socket: &Path, hub: Arc<Hub>) -> Self {
        let listener = UnixListener::bind(socket).unwrap();
        listener.set_nonblocking(true).unwrap();
        hub.registry().register(Arc::new(Echo)).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let sessions = Arc::new(Mutex::new(Vec::new()));
        let (accepting, open) = (stop.clone(), sessions.clone());
        let served = hub.clone();
        thread::spawn(move || {
            while !accepting.load(Ordering::Acquire) {
                let Ok((stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(10));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_millis(20)))
                    .unwrap();
                open.lock().unwrap().push(stream.try_clone().unwrap());
                let (hub, reader, closer) = (
                    served.clone(),
                    stream.try_clone().unwrap(),
                    stream.try_clone().unwrap(),
                );
                thread::spawn(move || {
                    let close = move || {
                        let _ = closer.shutdown(Shutdown::Both);
                    };
                    let _ = hub.serve(reader, stream, close, Principal::LocalUser, &|| false);
                });
            }
        });
        Self {
            hub,
            stop,
            sessions,
        }
    }

    /// Exec quits: no new sessions, and every open one is cut.
    fn stop(self, socket: &Path) {
        self.stop.store(true, Ordering::Release);
        for session in self.sessions.lock().unwrap().iter() {
            let _ = session.shutdown(Shutdown::Both);
        }
        let _ = std::fs::remove_file(socket);
    }
}

struct Agent {
    to_stub: UnixStream,
    from_stub: BufReader<UnixStream>,
}

impl Agent {
    fn launch(socket: &Path) -> Self {
        Self::launch_with(socket, RelayMode::Ordinary, None)
    }

    fn launch_with(socket: &Path, mode: RelayMode, auto_launch: Option<AutoLaunch>) -> Self {
        let (to_stub, stub_input) = UnixStream::pair().unwrap();
        let (stub_output, from_stub) = UnixStream::pair().unwrap();
        from_stub
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let socket = socket.to_path_buf();
        thread::spawn(move || {
            relay_with_launch(
                Some(&socket),
                BufReader::new(stub_input),
                stub_output,
                mode,
                auto_launch,
            )
        });
        Self {
            to_stub,
            from_stub: BufReader::new(from_stub),
        }
    }

    fn send(&mut self, message: Value) {
        let mut line = serde_json::to_vec(&message).unwrap();
        line.push(b'\n');
        self.to_stub.write_all(&line).unwrap();
    }

    fn receive(&mut self) -> Value {
        let mut line = String::new();
        self.from_stub.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn request(&mut self, id: u64, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        self.receive()
    }

    fn initialize(&mut self) -> Value {
        let result = self.request(0, "initialize", json!({"protocolVersion":"2025-06-18"}));
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        result
    }
}

fn socket_path() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let name = format!(
        "exec-mcp-{}-{}.sock",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    std::env::temp_dir().join(name)
}

fn call(name: &str, arguments: Value) -> Value {
    json!({ "name": name, "arguments": arguments })
}

#[test]
fn with_exec_closed_the_agent_still_starts_and_hears_why() {
    let socket = socket_path();
    let mut agent = Agent::launch(&socket);
    let init = agent.initialize();
    assert_eq!(init["result"]["serverInfo"]["name"], "exec");
    assert_eq!(init["result"]["capabilities"]["tools"]["listChanged"], true);
    assert_eq!(
        agent.request(1, "tools/list", json!({}))["result"]["tools"],
        json!([])
    );
    let failed = agent.request(2, "tools/call", call("echo_now", json!({})));
    assert_eq!(failed["result"]["isError"], true);
    assert_eq!(
        failed["result"]["structuredContent"]["code"],
        "exec_unavailable"
    );
    assert_eq!(failed["result"]["structuredContent"]["retryable"], true);
    assert_eq!(agent.request(3, "ping", json!({}))["result"], json!({}));
    assert_eq!(
        agent.request(4, "prompts/list", json!({}))["error"]["code"],
        -32000
    );
}

#[test]
fn with_exec_running_calls_reach_the_hub() {
    let socket = socket_path();
    let exec = FakeExec::start(&socket);
    let mut agent = Agent::launch(&socket);
    assert_eq!(
        agent.initialize()["result"]["instructions"],
        "Echo guidance."
    );
    let reply = agent.request(1, "tools/call", call("echo_now", json!({"n": 1})));
    assert_eq!(reply["result"]["structuredContent"]["n"], 1);
    exec.stop(&socket);
}

#[test]
fn parallel_calls_are_not_serialized_by_the_stub() {
    let socket = socket_path();
    let exec = FakeExec::start(&socket);
    let mut agent = Agent::launch(&socket);
    agent.initialize();
    agent.send(
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":call("echo_slow", json!({}))}),
    );
    agent.send(
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":call("echo_now", json!({}))}),
    );
    assert_eq!(agent.receive()["id"], 2);
    assert_eq!(agent.receive()["id"], 1);
    exec.stop(&socket);
}

#[test]
fn when_exec_starts_later_the_agent_is_told_and_calls_work() {
    let socket = socket_path();
    let mut agent = Agent::launch(&socket);
    agent.initialize();
    let exec = FakeExec::start(&socket);
    thread::sleep(Duration::from_millis(1_100));
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":call("echo_now", json!({"n": 2}))}));
    assert_eq!(
        agent.receive()["method"],
        "notifications/tools/list_changed"
    );
    assert_eq!(agent.receive()["result"]["structuredContent"]["n"], 2);
    exec.stop(&socket);
}

#[test]
fn when_exec_stops_mid_call_the_call_is_answered() {
    let socket = socket_path();
    let exec = FakeExec::start(&socket);
    let mut agent = Agent::launch(&socket);
    agent.initialize();
    agent.send(
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":call("echo_slow", json!({}))}),
    );
    thread::sleep(Duration::from_millis(200));
    exec.stop(&socket);
    let reply = agent.receive();
    assert_eq!(reply["id"], 1);
    assert_eq!(
        reply["result"]["structuredContent"]["code"],
        "exec_unavailable"
    );
}

#[test]
fn launch_regression_reserved_client_id_gets_an_invalid_request() {
    let mut agent = Agent::launch(&socket_path());
    agent.send(json!({
        "jsonrpc": "2.0",
        "id": "exec-mcp:client-request",
        "method": "ping",
    }));
    let reply = agent.receive();
    assert_eq!(reply["id"], "exec-mcp:client-request");
    assert_eq!(reply["error"]["code"], -32600);
}
