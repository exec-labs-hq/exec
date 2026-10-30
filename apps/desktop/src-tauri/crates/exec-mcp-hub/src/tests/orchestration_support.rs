//! A swarm tool provider, an authority with one session per access level, and
//! the helpers that drive them, shared by the orchestration hub tests.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use exec_mcp_protocol::tool::{Effect, Scope, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::json;

use super::support::Agent;
use crate::{
    CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess, Principal, Provider, ToolCall,
};

pub(super) const MEMBER_TOOLS: [&str; 3] = [
    "orchestration_send",
    "orchestration_status",
    "orchestration_wait",
];

pub(super) const DELEGATE_TOOLS: [&str; 4] = [
    "orchestration_catalog",
    "orchestration_delegate",
    "orchestration_lease",
    "orchestration_stop",
];

pub(super) fn scope(access: OrchestrationAccess, run: Option<&str>) -> ConversationScope {
    ConversationScope {
        user_id: "user-1".into(),
        thread_id: "thread-1".into(),
        conversation_id: format!("c-{access:?}"),
        run_id: run.map(str::to_owned),
        orchestration: access,
        capability_id: format!("cap-{access:?}"),
    }
}

pub(super) struct Authority {
    scopes: Vec<(&'static str, ConversationScope)>,
    /// What every conversation's inbox holds, for the unread trailer.
    unread: Arc<AtomicU64>,
}

impl CapabilityAuthority for Authority {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn unread_messages(&self, _: &ConversationScope) -> Option<u64> {
        Some(self.unread.load(Ordering::SeqCst))
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        self.scopes
            .iter()
            .find(|(secret, _)| *secret == token)
            .map(|(_, scope)| scope.clone())
    }

    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
}

pub(super) fn descriptor(name: &str, scope: Option<Scope>, class: ToolClass) -> ToolDescriptor {
    ToolDescriptor {
        name: name.into(),
        title: None,
        description: format!("The {name} test tool."),
        input_schema: json!({ "type": "object" }),
        effect: Effect::Read,
        scope,
        timeout_ms: Some(5_000),
        max_in_flight: None,
        class,
    }
}

/// Every swarm tool, plus an ordinary one and a Loop one, behind the real scopes.
#[derive(Default)]
pub(super) struct Swarm {
    pub(super) calls: Mutex<Vec<String>>,
    /// Set by `cancel`, which is how a parked wait is told to give up.
    cancelled: (Mutex<bool>, Condvar),
    pub(super) parked: AtomicBool,
}

impl Provider for Swarm {
    fn id(&self) -> &str {
        "orchestration"
    }

    fn catalog(&self) -> Vec<ToolDescriptor> {
        let mut tools: Vec<_> = MEMBER_TOOLS
            .iter()
            .map(|name| {
                let class = if *name == "orchestration_wait" {
                    ToolClass::Parked
                } else {
                    ToolClass::Call
                };
                descriptor(name, Some(Scope::OrchestrationMember), class)
            })
            .collect();
        tools.extend(
            DELEGATE_TOOLS
                .iter()
                .map(|name| descriptor(name, Some(Scope::OrchestrationDelegate), ToolClass::Call)),
        );
        tools.push(descriptor("open_tool", None, ToolClass::Call));
        tools.push(descriptor(
            "loop_status",
            Some(Scope::LoopRun),
            ToolClass::Call,
        ));
        tools
    }

    fn instructions_for(&self, principal: &Principal) -> Option<String> {
        match principal {
            Principal::Conversation(scope) => match scope.orchestration {
                OrchestrationAccess::Member => Some("member guidance".into()),
                OrchestrationAccess::Delegate => Some("member guidance\ndelegate guidance".into()),
                _ => None,
            },
            _ => None,
        }
    }

    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.calls.lock().unwrap().push(call.tool.clone());
        if call.tool == "orchestration_wait" {
            self.parked.store(true, Ordering::SeqCst);
            let (flag, wake) = &self.cancelled;
            let mut cancelled = flag.lock().unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while !*cancelled {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                cancelled = wake.wait_timeout(cancelled, left).unwrap().0;
            }
            *cancelled = false;
            self.parked.store(false, Ordering::SeqCst);
        }
        Ok(json!({ "ok": true }).into())
    }

    fn cancel(&self, _: &str) {
        *self.cancelled.0.lock().unwrap() = true;
        self.cancelled.1.notify_all();
    }
}

pub(super) const ACCESSES: [(&str, OrchestrationAccess); 4] = [
    ("none", OrchestrationAccess::None),
    ("member", OrchestrationAccess::Member),
    ("delegate", OrchestrationAccess::Delegate),
    ("readback", OrchestrationAccess::Readback),
];

pub(super) fn hub() -> (Arc<Hub>, Arc<Swarm>) {
    let (hub, provider, _) = hub_with_inbox();
    (hub, provider)
}

/// Like [`hub`], plus the unread count every session's inbox reports.
pub(super) fn hub_with_inbox() -> (Arc<Hub>, Arc<Swarm>, Arc<AtomicU64>) {
    let hub = Hub::new();
    let provider = Arc::new(Swarm::default());
    hub.registry().register(provider.clone()).unwrap();
    let mut scopes: Vec<_> = ACCESSES
        .iter()
        .map(|(token, access)| (*token, scope(*access, None)))
        .collect();
    scopes.push((
        "delegate-run",
        scope(OrchestrationAccess::Delegate, Some("run-1")),
    ));
    let unread = Arc::new(AtomicU64::new(0));
    hub.set_authority(Arc::new(Authority {
        scopes,
        unread: unread.clone(),
    }));
    (hub, provider, unread)
}

pub(super) fn open(hub: &Arc<Hub>, token: &str) -> Agent {
    let mut agent = Agent::connect(hub);
    agent.send(json!({"t":"hello","v":1,"token":token}));
    assert_eq!(agent.receive()["t"], "welcome");
    agent
}

pub(super) fn listed(agent: &mut Agent) -> Vec<String> {
    agent.send(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    let mut names: Vec<String> = agent.receive()["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    names.sort();
    names
}

pub(super) fn sorted(names: &[&str]) -> Vec<String> {
    let mut names: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
    names.sort();
    names
}

pub(super) fn call_is_error(agent: &mut Agent, id: u64, tool: &str) -> bool {
    agent.call(id, tool, json!({}));
    agent.receive()["result"]["isError"] == true
}

pub(super) fn eventually(what: &str, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub(super) fn park(agent: &mut Agent, id: u64, provider: &Swarm) {
    agent.call(id, "orchestration_wait", json!({}));
    eventually("the wait to park", || {
        provider.parked.load(Ordering::SeqCst)
    });
}
