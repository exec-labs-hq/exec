//! Real-socket external admission, metadata and revocation regressions.
use super::{canvas_support::Peer, support::tool};
use crate::{
    CapabilityAuthority, ConversationScope, ExternalScope, Hub, OrchestrationAccess, Principal,
    Provider, ToolCall,
};
use exec_mcp_protocol::{
    external::{ExternalPolicy, ExternalRequest},
    tool::{Effect, Scope, ToolDescriptor, ToolOutcome},
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex,
};

struct Authority {
    live: AtomicBool,
    ended: AtomicUsize,
}
impl CapabilityAuthority for Authority {
    fn verify(&self, token: &str) -> Option<ConversationScope> {
        (token == "child-secret").then(|| ConversationScope {
            user_id: "user".into(),
            thread_id: "owned-thread".into(),
            conversation_id: "real-child".into(),
            run_id: Some("run".into()),
            orchestration: OrchestrationAccess::Delegate,
            capability_id: "child".into(),
        })
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        self.live.load(Ordering::Acquire)
    }
    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
    fn verify_external(&self, request: &ExternalRequest, secret: &str) -> Option<ExternalScope> {
        if secret != "private-secret" || request.connection_id != "approved" {
            return None;
        }
        let mut scope = scope();
        scope.policy = scope
            .policy
            .restricted(&request.toolsets, request.read_only)?;
        Some(scope)
    }
    fn still_valid_external(&self, _: &ExternalScope) -> bool {
        self.live.load(Ordering::Acquire)
    }
    fn session_ended_external(&self, _: &ExternalScope) {
        self.ended.fetch_add(1, Ordering::AcqRel);
    }
    fn external_policy_for_conversation(&self, _: &ConversationScope) -> Option<ExternalPolicy> {
        scope().policy.restricted(&["browser".into()], true)
    }
    fn conversation_metadata(&self, _: &ConversationScope) -> Option<(String, String)> {
        Some(("child-project".into(), "/owned-child-checkout".into()))
    }
    fn external_session_for_conversation(&self, _: &ConversationScope) -> Option<String> {
        Some(scope().session_id)
    }
}
fn scope() -> ExternalScope {
    ExternalScope {
        connection_id: "approved".into(),
        user_id: "user".into(),
        organization_id: "org".into(),
        account_epoch: 1,
        grant_revision: 1,
        session_id: "durable-session-uuid".into(),
        thread_id: "owned-thread".into(),
        project_id: "owned-project".into(),
        workspace_path: "/approved".into(),
        run_id: None,
        expires_at_ms: i64::MAX,
        policy: ExternalPolicy {
            toolsets: vec!["browser".into()],
            allow_write: true,
            allow_external: true,
            personal_memory: false,
        },
    }
}
#[derive(Default)]
struct Catalog {
    calls: AtomicUsize,
    metadata: Mutex<Vec<(String, String, String)>>,
    retired: Mutex<Vec<String>>,
}
impl Provider for Catalog {
    fn session_ended(&self, session: &str) {
        self.retired.lock().unwrap().push(session.into());
    }
    fn id(&self) -> &str {
        "external-fixture"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        let mut open = tool("browser_open", None, None);
        open.effect = Effect::External;
        let mut loop_tool = tool("loop_status", None, None);
        loop_tool.scope = Some(Scope::LoopRun);
        vec![
            tool("browser_tabs", None, None),
            open,
            tool("canvas_list", None, None),
            loop_tool,
        ]
    }
    fn instructions(&self) -> Option<String> {
        Some("Do not leak disabled canvas guidance".into())
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.calls.fetch_add(1, Ordering::AcqRel);
        Ok(json!({"session":call.session}).into())
    }
    fn session_started(
        &self,
        session: &str,
        project: Option<&str>,
        workspace: Option<&str>,
        _: Option<&str>,
    ) {
        self.metadata.lock().unwrap().push((
            session.into(),
            project.unwrap_or_default().into(),
            workspace.unwrap_or_default().into(),
        ));
    }
}
fn setup() -> (Arc<Hub>, Arc<Authority>, Arc<Catalog>) {
    let hub = Hub::new();
    let authority = Arc::new(Authority {
        live: AtomicBool::new(true),
        ended: AtomicUsize::new(0),
    });
    let catalog = Arc::new(Catalog::default());
    hub.set_authority(authority.clone());
    hub.registry().register(catalog.clone()).unwrap();
    (hub, authority, catalog)
}
fn hello(read_only: bool) -> Value {
    json!({"t":"hello","v":1,"required_principal":"external","token":"private-secret",
        "project_id":"forged","workspace_path":"/forged","harness_id":"cursor",
        "external":{"connection_id":"approved","workspace_path":"/approved","toolsets":["browser"],"read_only":read_only}})
}
fn call(peer: &mut Peer, id: u64, tool: &str) -> Value {
    peer.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":{}}}));
    peer.receive()
}
#[test]
fn verified_external_uses_authoritative_metadata_and_filtered_guidance() {
    let (hub, authority, catalog) = setup();
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(hello(false));
    assert_eq!(
        peer.receive(),
        json!({"t":"welcome","v":1,"principal":"external"})
    );
    let init = peer.request(1, "initialize");
    assert!(!init["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("canvas"));
    assert_eq!(
        call(&mut peer, 2, "browser_tabs")["result"]["structuredContent"]["session"],
        "durable-session-uuid"
    );
    assert_eq!(
        *catalog.metadata.lock().unwrap(),
        vec![(
            "durable-session-uuid".into(),
            "owned-project".into(),
            "/approved".into()
        )]
    );
    peer.finish().unwrap();
    assert_eq!(authority.ended.load(Ordering::Acquire), 1);
}
#[test]
fn read_only_and_hidden_tool_call_have_the_same_policy_as_listing() {
    let (hub, _, catalog) = setup();
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(hello(true));
    peer.receive();
    let listed = peer.request(1, "tools/list");
    let names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["browser_tabs"]);
    for (id, name) in [(2, "browser_open"), (3, "canvas_list"), (4, "loop_status")] {
        assert_eq!(
            call(&mut peer, id, name)["result"]["structuredContent"]["code"],
            "not_allowed"
        );
    }
    assert_eq!(catalog.calls.load(Ordering::Acquire), 0);
    peer.finish().unwrap();
}
#[test]
fn external_request_never_falls_back_to_local_or_conversation_authority() {
    for mutation in ["unknown", "missing-token", "missing-proof", "canvas"] {
        let (hub, _, catalog) = setup();
        let mut peer = Peer::connect(hub, Principal::LocalUser);
        let mut value = hello(false);
        match mutation {
            "unknown" => value["token"] = json!("unknown"),
            "missing-token" => {
                value.as_object_mut().unwrap().remove("token");
            }
            "missing-proof" => {
                value.as_object_mut().unwrap().remove("required_principal");
            }
            _ => value["required_principal"] = json!("canvas"),
        }
        peer.send(value);
        let reply = peer.receive();
        assert_eq!(reply["code"], "not_allowed");
        assert!(!reply.to_string().contains("private-secret"));
        peer.finish().unwrap();
        assert!(catalog.metadata.lock().unwrap().is_empty());
    }
}
#[test]
fn revoke_closes_idle_socket_and_retires_external_owner_once() {
    let (hub, authority, _) = setup();
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(hello(false));
    peer.receive();
    authority.live.store(false, Ordering::Release);
    peer.settled().unwrap();
    assert_eq!(authority.ended.load(Ordering::Acquire), 1);
}
#[test]
fn installed_authority_requires_pairing_even_when_flags_are_removed() {
    let (hub, _, catalog) = setup();
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(json!({"t":"hello","v":1}));
    peer.receive();
    assert_eq!(peer.request(1, "tools/list")["result"]["tools"], json!([]));
    assert_eq!(
        call(&mut peer, 2, "browser_tabs")["result"]["structuredContent"]["code"],
        "not_allowed"
    );
    assert_eq!(catalog.calls.load(Ordering::Acquire), 0);
    peer.finish().unwrap();
}

#[test]
fn real_child_inherits_external_policy_in_discovery_call_and_native_recheck() {
    let (hub, _, catalog) = setup();
    let mut peer = Peer::connect(hub.clone(), Principal::LocalUser);
    peer.send(
        json!({"t":"hello","v":1,"token":"child-secret", "workspace_path":"/forged",
        "project_id":"forged"}),
    );
    peer.receive();
    let listed = peer.request(1, "tools/list");
    assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 1);
    assert_eq!(listed["result"]["tools"][0]["name"], "browser_tabs");
    assert_eq!(
        call(&mut peer, 2, "browser_open")["result"]["structuredContent"]["code"],
        "not_allowed"
    );
    let child = hub.authority().unwrap().verify("child-secret").unwrap();
    assert!(!hub.authorizes_tool(&Principal::Conversation(child.clone()), "canvas_list"));
    assert!(hub.authorizes_tool(&Principal::Conversation(child), "browser_tabs"));
    let metadata = catalog.metadata.lock().unwrap();
    assert_eq!(metadata[0].1, "child-project");
    assert_eq!(metadata[0].2, "/owned-child-checkout");
    drop(metadata);
    peer.finish().unwrap();
}

#[test]
fn revoked_during_admission_retires_allocated_scope_before_refusal() {
    let (hub, authority, catalog) = setup();
    authority.live.store(false, Ordering::Release);
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(hello(false));
    assert_eq!(peer.receive()["code"], "not_allowed");
    peer.finish().unwrap();
    assert_eq!(authority.ended.load(Ordering::Acquire), 1);
    assert!(catalog.metadata.lock().unwrap().is_empty());
}

#[path = "external_lifecycle.rs"]
mod lifecycle;
