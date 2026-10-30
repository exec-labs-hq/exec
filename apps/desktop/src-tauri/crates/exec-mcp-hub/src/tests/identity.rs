//! Who is calling: a conversation capability decides what a session may see and do.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use exec_mcp_protocol::tool::{Effect, Scope, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::json;

use super::support::Agent;
use crate::{
    CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess, Principal, Provider, ToolCall,
};

struct Authority {
    scopes: Vec<(String, ConversationScope)>,
    revoked: Mutex<HashSet<String>>,
}

impl CapabilityAuthority for Authority {
    fn permits_loop_run(&self, scope: &ConversationScope) -> bool {
        scope.run_id.is_some() && self.still_valid(scope)
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        self.scopes
            .iter()
            .find(|(secret, _)| secret == token)
            .map(|(_, scope)| scope.clone())
    }

    fn still_valid(&self, scope: &ConversationScope) -> bool {
        !self.revoked.lock().unwrap().contains(&scope.capability_id)
    }
}

fn scope(conversation: &str, run: Option<&str>) -> ConversationScope {
    ConversationScope {
        user_id: "user-1".into(),
        thread_id: "thread-1".into(),
        conversation_id: conversation.into(),
        run_id: run.map(str::to_owned),
        orchestration: OrchestrationAccess::None,
        capability_id: format!("cap-{conversation}"),
    }
}

struct Loops {
    seen: Mutex<Vec<Principal>>,
}

impl Provider for Loops {
    fn id(&self) -> &str {
        "loops"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        let tool = |name: &str, scope| ToolDescriptor {
            name: name.into(),
            title: None,
            description: format!("The {name} test tool."),
            input_schema: json!({ "type": "object" }),
            effect: Effect::Read,
            scope,
            timeout_ms: None,
            max_in_flight: None,
            class: ToolClass::Call,
        };
        vec![
            tool("open_tool", None),
            tool("loop_status", Some(Scope::LoopRun)),
        ]
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.seen.lock().unwrap().push(call.principal);
        Ok(json!({ "ok": true }).into())
    }
}

fn hub() -> (Arc<Hub>, Arc<Loops>, Arc<Authority>) {
    let hub = Hub::new();
    let loops = Arc::new(Loops {
        seen: Mutex::default(),
    });
    hub.registry().register(loops.clone()).unwrap();
    let authority = Arc::new(Authority {
        scopes: vec![
            ("run-secret".into(), scope("c-run", Some("run-1"))),
            ("chat-secret".into(), scope("c-chat", None)),
        ],
        revoked: Mutex::default(),
    });
    hub.set_authority(authority.clone());
    (hub, loops, authority)
}

fn open(hub: &Arc<Hub>, token: Option<&str>) -> Agent {
    let mut agent = Agent::connect(hub);
    let hello = match token {
        Some(token) => json!({"t":"hello","v":1,"token":token}),
        None => json!({"t":"hello","v":1}),
    };
    agent.send(hello);
    agent
}

fn listed(agent: &mut Agent) -> Vec<String> {
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    agent.receive()["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_run_conversation_sees_the_loop_tools_and_a_tokenless_session_does_not() {
    let (hub, _, _) = hub();
    let mut run = open(&hub, Some("run-secret"));
    assert_eq!(run.receive()["t"], "welcome");
    assert_eq!(listed(&mut run), ["loop_status", "open_tool"]);
    let mut local = open(&hub, None);
    assert_eq!(local.receive()["t"], "welcome");
    assert!(
        listed(&mut local).is_empty(),
        "an unpaired local caller has no tools"
    );
}

#[test]
fn a_conversation_with_no_run_never_sees_a_loop_tool_or_calls_one() {
    let (hub, loops, _) = hub();
    let mut chat = open(&hub, Some("chat-secret"));
    assert_eq!(chat.receive()["t"], "welcome");
    assert_eq!(listed(&mut chat), ["open_tool"]);
    chat.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"loop_status","arguments":{}}}));
    assert_eq!(chat.receive()["result"]["isError"], true);
    assert!(loops.seen.lock().unwrap().is_empty());
}

#[test]
fn an_unknown_token_is_rejected_at_the_handshake() {
    let (hub, _, _) = hub();
    let mut agent = open(&hub, Some("guess"));
    let rejected = agent.receive();
    assert_eq!(
        (rejected["t"].as_str(), rejected["code"].as_str()),
        (Some("rejected"), Some("not_allowed"))
    );
    assert!(
        !rejected.to_string().contains("guess"),
        "the token is never echoed"
    );
}

#[test]
fn the_provider_receives_the_verified_scope_not_an_argument() {
    let (hub, loops, _) = hub();
    let mut run = open(&hub, Some("run-secret"));
    run.receive();
    run.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"loop_status","arguments":{"runId":"someone-elses"}}}));
    assert_eq!(run.receive()["result"]["isError"], false);
    let seen = loops.seen.lock().unwrap();
    assert_eq!(
        seen.as_slice(),
        [Principal::Conversation(scope("c-run", Some("run-1")))]
    );
}

#[test]
fn a_revoked_capability_stops_working_in_an_open_session() {
    let (hub, loops, authority) = hub();
    let mut run = open(&hub, Some("run-secret"));
    run.receive();
    authority.revoked.lock().unwrap().insert("cap-c-run".into());
    run.send(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"open_tool","arguments":{}}}));
    assert_eq!(run.receive()["result"]["isError"], true);
    assert!(loops.seen.lock().unwrap().is_empty());
}
