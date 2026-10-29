use crate::{
    CanvasScope, CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess, Principal,
    Provider, ToolCall,
};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

pub(super) const TOKEN: &str = "synthetic_scope_token";
pub(super) const GUIDANCE: &str = "Generic browser guidance must remain ordinary.";
pub(super) fn canvas_scope() -> CanvasScope {
    CanvasScope {
        user_id: "user".into(),
        account_epoch: 7,
        thread_id: "thread".into(),
        project_id: "cp_00000000-0000-4000-8000-000000000001".into(),
        run_id: "run".into(),
        harness_session_id: "00000000-0000-4000-8000-000000000002".into(),
        capability_id: "canvas-capability".into(),
    }
}
pub(super) fn conversation_scope() -> ConversationScope {
    ConversationScope {
        user_id: "user".into(),
        thread_id: "thread".into(),
        conversation_id: "conversation".into(),
        run_id: None,
        orchestration: OrchestrationAccess::None,
        capability_id: "conversation-capability".into(),
    }
}
pub(super) struct Authority {
    pub(super) conversation: bool,
    pub(super) canvas: bool,
    pub(super) valid_checks: AtomicUsize,
    pub(super) verify_conversation: AtomicUsize,
    pub(super) deny_at: usize,
    pub(super) ended: AtomicUsize,
}
impl CapabilityAuthority for Authority {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        self.verify_conversation.fetch_add(1, Ordering::SeqCst);
        (self.conversation && token == TOKEN).then(conversation_scope)
    }
    fn still_valid(&self, _: &ConversationScope) -> bool {
        true
    }
    fn verify_canvas(&self, token: &str) -> Option<CanvasScope> {
        (self.canvas && token == TOKEN).then(canvas_scope)
    }
    fn still_valid_canvas(&self, _: &CanvasScope) -> bool {
        self.valid_checks.fetch_add(1, Ordering::SeqCst) + 1 < self.deny_at
    }
    fn session_ended_canvas(&self, _: &CanvasScope) {
        self.ended.fetch_add(1, Ordering::SeqCst);
    }
}
#[derive(Default)]
pub(super) struct Catalog {
    pub(super) seen: Mutex<Vec<Principal>>,
}
impl Provider for Catalog {
    fn id(&self) -> &str {
        "scopes"
    }
    fn instructions(&self) -> Option<String> {
        Some(GUIDANCE.into())
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        ["canvas_list", "browser_open", "canvas_fake"]
            .into_iter()
            .map(|name| ToolDescriptor {
                name: name.into(),
                title: None,
                description: "Synthetic scope tool.".into(),
                input_schema: json!({"type":"object"}),
                effect: Effect::Read,
                scope: None,
                timeout_ms: None,
                max_in_flight: None,
                class: ToolClass::Call,
            })
            .collect()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.seen.lock().unwrap().push(call.principal);
        Ok(json!({}).into())
    }
}
pub(super) fn hub(
    conversation: bool,
    canvas: bool,
    deny_at: usize,
) -> (Arc<Hub>, Arc<Authority>, Arc<Catalog>) {
    let hub = Hub::new();
    let authority = Arc::new(Authority {
        conversation,
        canvas,
        deny_at,
        valid_checks: AtomicUsize::new(0),
        verify_conversation: AtomicUsize::new(0),
        ended: AtomicUsize::new(0),
    });
    let catalog = Arc::new(Catalog::default());
    hub.set_authority(authority.clone());
    hub.registry().register(catalog.clone()).unwrap();
    (hub, authority, catalog)
}
