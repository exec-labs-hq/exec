//! Conformance: a real session over a socket pair, driven like an agent would.

mod authorizes;
#[path = "canvas_scope_authority.rs"]
mod canvas_authority;
mod canvas_priority;
mod canvas_scope;
#[path = "canvas_scope_support.rs"]
mod canvas_support;
mod decorator;
mod early_cancel;
mod external;
mod external_video;
mod identity;
mod native_admission;
mod orchestration_parked;
mod orchestration_scopes;
mod orchestration_support;
mod support;
mod teardown_tests;

use std::io::Write;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use exec_mcp_protocol::tool::{ToolDescriptor, ToolOutcome};
use serde_json::json;

use crate::{Hub, Provider, ToolCall};
use support::{hub_with_provider, tool, Agent};

#[test]
fn initialize_list_and_call() {
    let (hub, _) = hub_with_provider();
    let mut agent = Agent::connect(&hub);
    agent.send(json!({"t":"hello","v":1,"client":"test"}));
    assert_eq!(agent.receive()["t"], "welcome");
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2099-01-01"}}));
    let init = agent.receive();
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "exec");
    assert_eq!(init["result"]["capabilities"]["tools"]["listChanged"], true);
    assert_eq!(init["result"]["instructions"], "Test guidance.");

    agent.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    let names: Vec<_> = agent.receive()["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        names,
        [
            "test_echo",
            "test_panic",
            "test_session",
            "test_single",
            "test_slow"
        ]
    );

    agent.call(3, "test_echo", json!({"url":"https://example.com"}));
    let reply = agent.receive();
    assert_eq!(reply["id"], 3);
    assert_eq!(reply["result"]["isError"], false);
    assert_eq!(
        reply["result"]["structuredContent"]["url"],
        "https://example.com"
    );
}

#[test]
fn protocol_faults_are_json_rpc_errors() {
    let (hub, _) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "nope_missing", json!({}));
    assert_eq!(agent.receive()["error"]["code"], -32602);
    agent.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"test_echo","arguments":[1]}}));
    assert_eq!(agent.receive()["error"]["code"], -32602);
    agent.send(json!({"jsonrpc":"2.0","id":3,"method":"resources/list"}));
    assert_eq!(agent.receive()["error"]["code"], -32601);
    agent.output.write_all(b"{not json\n").unwrap();
    assert_eq!(agent.receive()["error"]["code"], -32700);
    agent
        .output
        .write_all(&vec![b'x'; 2 * 1024 * 1024])
        .unwrap();
    agent.output.write_all(b"\n").unwrap();
    assert_eq!(agent.receive()["error"]["code"], -32600);
    agent.send(json!({"jsonrpc":"2.0","id":4,"method":"ping"}));
    assert_eq!(agent.receive()["result"], json!({}));
}

#[test]
fn calls_run_in_parallel_and_answer_independently() {
    let (hub, _) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "test_single", json!({}));
    agent.call(2, "test_echo", json!({"n":2}));
    assert_eq!(
        agent.receive()["id"],
        2,
        "a fast call is not held behind a slow one"
    );
    assert_eq!(agent.receive()["id"], 1);
}

#[test]
fn a_call_past_its_deadline_times_out_and_is_cancelled() {
    let (hub, provider) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "test_slow", json!({}));
    let reply = agent.receive();
    assert_eq!(reply["result"]["isError"], true);
    assert_eq!(reply["result"]["structuredContent"]["code"], "timeout");
    assert_eq!(reply["result"]["structuredContent"]["retryable"], true);
    assert_eq!(provider.cancelled.lock().unwrap().len(), 1);
}

#[test]
fn a_cancelled_call_is_never_answered() {
    let (hub, provider) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "test_single", json!({}));
    agent
        .send(json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}));
    agent.call(2, "test_echo", json!({}));
    assert_eq!(agent.receive()["id"], 2);
    thread::sleep(Duration::from_millis(800));
    agent.send(json!({"jsonrpc":"2.0","id":3,"method":"ping"}));
    assert_eq!(
        agent.receive()["id"],
        3,
        "no late reply for the cancelled call"
    );
    assert_eq!(provider.cancelled.lock().unwrap().len(), 1);
}

#[test]
fn a_panicking_provider_fails_one_call_not_the_session() {
    let (hub, _) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "test_panic", json!({}));
    assert_eq!(
        agent.receive()["result"]["structuredContent"]["code"],
        "internal"
    );
    agent.call(2, "test_echo", json!({}));
    assert_eq!(agent.receive()["result"]["isError"], false);
}

#[test]
fn a_tool_at_its_limit_answers_busy() {
    let (hub, _) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    agent.call(1, "test_single", json!({}));
    thread::sleep(Duration::from_millis(50));
    agent.call(2, "test_single", json!({}));
    let busy = agent.receive();
    assert_eq!(busy["id"], 2);
    assert_eq!(busy["result"]["structuredContent"]["code"], "busy");
    assert_eq!(agent.receive()["id"], 1);
}

#[test]
fn each_session_calls_under_its_own_id_and_its_end_is_reported_once() {
    let (hub, provider) = hub_with_provider();
    let mut first = Agent::ready(&hub);
    let mut second = Agent::ready(&hub);
    let session_of = |agent: &mut Agent, id| {
        agent.call(id, "test_session", json!({}));
        agent.receive()["result"]["structuredContent"]["session"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let first_id = session_of(&mut first, 1);
    assert_eq!(
        session_of(&mut first, 2),
        first_id,
        "stable for the session"
    );
    let second_id = session_of(&mut second, 3);
    assert_ne!(first_id, second_id);

    first.output.shutdown(std::net::Shutdown::Both).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while provider.ended.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(*provider.ended.lock().unwrap(), [first_id]);
}

#[test]
fn initialized_sessions_hear_that_the_tool_list_changed() {
    let (hub, provider) = hub_with_provider();
    let mut agent = Agent::ready(&hub);
    let registered: Arc<dyn Provider> = provider;
    hub.registry().unregister(&registered);
    assert_eq!(
        agent.receive()["method"],
        "notifications/tools/list_changed"
    );
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    assert_eq!(agent.receive()["result"]["tools"], json!([]));
}

#[test]
fn a_hello_this_hub_cannot_honor_is_rejected() {
    let hub = Hub::new();
    let mut agent = Agent::connect(&hub);
    agent.send(json!({"t":"hello","v":1,"token":"abc"}));
    assert_eq!(agent.receive()["code"], "not_allowed");
    let mut agent = Agent::connect(&hub);
    agent.send(json!({"t":"hello","v":2}));
    assert_eq!(agent.receive()["t"], "rejected");
    let mut agent = Agent::connect(&hub);
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize"}));
    assert_eq!(agent.receive()["t"], "rejected");
}

#[test]
fn sessions_beyond_the_limit_are_refused_busy() {
    let hub = Hub::new();
    let seated: Vec<_> = (0..exec_mcp_protocol::limits::MAX_SESSIONS)
        .map(|_| Agent::ready(&hub))
        .collect();
    let mut extra = Agent::connect(&hub);
    extra.send(json!({"t":"hello","v":1}));
    assert_eq!(extra.receive()["code"], "busy");
    drop(seated);
}

#[test]
fn a_duplicate_or_foreign_tool_name_is_refused_whole() {
    struct Other;
    impl Provider for Other {
        fn id(&self) -> &str {
            "other"
        }
        fn catalog(&self) -> Vec<ToolDescriptor> {
            vec![tool("other_ok", None, None), tool("test_echo", None, None)]
        }
        fn call(&self, _call: ToolCall) -> ToolOutcome {
            Ok(json!({}).into())
        }
    }
    let (hub, _) = hub_with_provider();
    assert!(hub.registry().register(Arc::new(Other)).is_err());
    assert!(hub.registry().resolve("other_ok").is_none());
}

#[test]
fn session_started_delivers_project_id_from_hello() {
    let (hub, provider) = hub_with_provider();
    let mut agent = Agent::connect(&hub);
    agent.send(
        json!({"t":"hello","v":1,"project_id":"project-omega","workspace_path":"/tmp/omega"}),
    );
    assert_eq!(agent.receive()["t"], "welcome");
    let started = provider.started.first();
    assert_eq!(started.1.as_deref(), Some("project-omega"));
    assert_eq!(started.2.as_deref(), Some("/tmp/omega"));
}
