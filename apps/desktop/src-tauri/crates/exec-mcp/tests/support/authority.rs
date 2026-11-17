use super::support::TOKEN;
use exec_mcp_hub::{
    CanvasScope, CapabilityAuthority, ConversationScope, Hub, OrchestrationAccess, Principal,
    Provider, ToolCall,
};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

pub struct Authority {
    pub live: AtomicBool,
    conversation: bool,
}
impl CapabilityAuthority for Authority {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        (self.conversation && token == TOKEN && self.live.load(Ordering::Acquire)).then(|| {
            ConversationScope {
                user_id: "user".into(),
                thread_id: "thread".into(),
                conversation_id: "conversation".into(),
                run_id: None,
                orchestration: OrchestrationAccess::None,
                capability_id: "conversation-capability".into(),
            }
        })
    }
    fn still_valid(&self, _scope: &ConversationScope) -> bool {
        self.live.load(Ordering::Acquire)
    }
    fn verify_canvas(&self, token: &str) -> Option<CanvasScope> {
        (!self.conversation && token == TOKEN && self.live.load(Ordering::Acquire)).then(|| {
            CanvasScope {
                user_id: "user".into(),
                account_epoch: 7,
                thread_id: "thread".into(),
                project_id: "cp_00000000-0000-4000-8000-000000000000".into(),
                run_id: "run".into(),
                harness_session_id: "00000000-0000-4000-8000-000000000001".into(),
                capability_id: "canvas-capability".into(),
            }
        })
    }
    fn still_valid_canvas(&self, _scope: &CanvasScope) -> bool {
        self.live.load(Ordering::Acquire)
    }
    fn session_ended_canvas(&self, _scope: &CanvasScope) {
        self.live.store(false, Ordering::Release);
    }
}

#[derive(Default)]
pub struct Echo {
    pub calls: AtomicUsize,
}
impl Provider for Echo {
    fn id(&self) -> &str {
        "scope_echo"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![ToolDescriptor {
            name: "canvas_list".into(),
            title: None,
            description: "Read scoped state.".into(),
            input_schema: json!({"type":"object"}),
            effect: Effect::Read,
            scope: None,
            timeout_ms: None,
            max_in_flight: None,
            class: ToolClass::Call,
        }]
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        self.calls.fetch_add(1, Ordering::AcqRel);
        let principal = match call.principal {
            Principal::Canvas(_) => "canvas",
            Principal::Terminal(_) => "terminal",
            Principal::Conversation(_) => "conversation",
            Principal::LocalUser => "local",
            Principal::ExternalClient(_) => "external",
        };
        Ok(json!({"principal":principal}).into())
    }
}

pub fn gateway(conversation: bool) -> (Arc<Hub>, Arc<Authority>, Arc<Echo>) {
    let hub = Hub::new();
    let authority = Arc::new(Authority {
        live: AtomicBool::new(true),
        conversation,
    });
    let provider = Arc::new(Echo::default());
    hub.set_authority(authority.clone());
    hub.registry().register(provider.clone()).unwrap();
    (hub, authority, provider)
}
