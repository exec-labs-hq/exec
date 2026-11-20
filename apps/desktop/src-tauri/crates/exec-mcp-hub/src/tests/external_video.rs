//! The curated `video` external toolset over a real Hub socket: listing and calling share one policy.
use super::{canvas_support::Peer, support::tool};
use crate::{
    CapabilityAuthority, ConversationScope, ExternalScope, Hub, Principal, Provider, ToolCall,
};
use exec_mcp_protocol::{
    external::{ExternalPolicy, ExternalRequest},
    tool::{Effect, ToolDescriptor, ToolOutcome},
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

struct Authority;
impl CapabilityAuthority for Authority {
    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
    fn verify_external(&self, request: &ExternalRequest, secret: &str) -> Option<ExternalScope> {
        (secret == "private-secret").then_some(())?;
        let granted = ExternalPolicy {
            toolsets: vec!["video".into(), "canvas".into(), "browser".into()],
            allow_write: true,
            allow_external: true,
            personal_memory: false,
        };
        Some(ExternalScope {
            connection_id: "approved".into(),
            user_id: "user".into(),
            organization_id: "org".into(),
            account_epoch: 1,
            grant_revision: 1,
            session_id: "session".into(),
            thread_id: "thread".into(),
            project_id: "project".into(),
            workspace_path: "/approved".into(),
            run_id: None,
            expires_at_ms: i64::MAX,
            policy: granted.restricted(&request.toolsets, request.read_only)?,
        })
    }
    fn still_valid_external(&self, _: &ExternalScope) -> bool {
        true
    }
    fn session_ended_external(&self, _: &ExternalScope) {}
}

#[derive(Default)]
struct Catalog(AtomicUsize);
impl Provider for Catalog {
    fn id(&self) -> &str {
        "video-fixture"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        let with = |name: &str, effect: Effect| {
            let mut descriptor = tool(name, None, None);
            descriptor.effect = effect;
            descriptor
        };
        vec![
            with("canvas_timeline_read", Effect::Read),
            with("canvas_timeline_edit", Effect::Write),
            with("canvas_render_start", Effect::External),
            with("canvas_render_jsx", Effect::Write),
            with("canvas_list", Effect::Read),
            with("browser_tabs", Effect::Read),
        ]
    }
    fn call(&self, _: ToolCall) -> ToolOutcome {
        self.0.fetch_add(1, Ordering::AcqRel);
        Ok(json!({"ok": true}).into())
    }
}

fn open(toolsets: Value, read_only: bool) -> (Peer, Arc<Catalog>) {
    let hub = Hub::new();
    hub.set_authority(Arc::new(Authority));
    let catalog = Arc::new(Catalog::default());
    hub.registry().register(catalog.clone()).unwrap();
    let mut peer = Peer::connect(hub, Principal::LocalUser);
    peer.send(json!({"t":"hello","v":1,"required_principal":"external","token":"private-secret",
        "external":{"connection_id":"approved","workspace_path":"/approved","toolsets":toolsets,"read_only":read_only}}));
    assert_eq!(peer.receive()["principal"], "external");
    (peer, catalog)
}
fn names(peer: &mut Peer) -> Vec<String> {
    let listed = peer.request(1, "tools/list");
    listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}
fn call(peer: &mut Peer, id: u64, name: &str) -> Value {
    peer.send(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":{}}}));
    peer.receive()
}

#[test]
fn video_toolset_lists_and_calls_only_video_tools() {
    let (mut peer, catalog) = open(json!(["video"]), false);
    assert_eq!(
        names(&mut peer),
        [
            "canvas_render_start",
            "canvas_timeline_edit",
            "canvas_timeline_read"
        ]
    );
    for (id, hidden) in [
        (2, "canvas_render_jsx"),
        (3, "canvas_list"),
        (4, "browser_tabs"),
    ] {
        assert_eq!(
            call(&mut peer, id, hidden)["result"]["structuredContent"]["code"],
            "not_allowed"
        );
    }
    assert_eq!(
        call(&mut peer, 5, "canvas_timeline_edit")["result"]["isError"],
        false
    );
    assert_eq!(catalog.0.load(Ordering::Acquire), 1);
    peer.finish().unwrap();
}

#[test]
fn video_read_only_hides_write_and_external_tools_and_refuses_guessed_calls() {
    let (mut peer, catalog) = open(json!(["video"]), true);
    assert_eq!(names(&mut peer), ["canvas_timeline_read"]);
    for (id, name) in [(2, "canvas_timeline_edit"), (3, "canvas_render_start")] {
        assert_eq!(
            call(&mut peer, id, name)["result"]["structuredContent"]["code"],
            "not_allowed"
        );
    }
    assert_eq!(catalog.0.load(Ordering::Acquire), 0);
    peer.finish().unwrap();
}

#[test]
fn video_alone_does_not_widen_to_canvas_and_canvas_keeps_everything() {
    let (mut peer, _) = open(json!(["canvas"]), false);
    assert_eq!(
        names(&mut peer),
        [
            "canvas_list",
            "canvas_render_jsx",
            "canvas_render_start",
            "canvas_timeline_edit",
            "canvas_timeline_read"
        ]
    );
    peer.finish().unwrap();
}
