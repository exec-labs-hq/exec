//! The hub has ONE authority. Conversation capabilities stay with the Store; Canvas capabilities are
//! answered by the ephemeral registry.

use std::sync::Arc;

use exec_mcp_hub::{CanvasScope, CapabilityAuthority, ConversationScope};

use super::canvas_grants::CanvasGrants;

pub(crate) struct ComposedAuthority {
    store: Arc<dyn CapabilityAuthority>,
    canvas: Arc<CanvasGrants>,
    external: Option<Arc<super::external::ExternalAuthority>>,
    terminal: Option<super::terminal::TerminalAuthority>,
}

impl ComposedAuthority {
    pub(crate) fn with_external(
        store: Arc<dyn CapabilityAuthority>,
        canvas: Arc<CanvasGrants>,
        domain: Arc<exec_domain::store::Store>,
        clock: Arc<exec_domain::SystemClock>,
        accounts: Arc<crate::accounts::AccountAuthority>,
        native: Arc<crate::capabilities::SessionAuthority>,
        terminals: Arc<exec_domain::pty::TerminalToolGrants>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            canvas,
            terminal: Some(super::terminal::TerminalAuthority {
                grants: terminals,
                store: domain.clone(),
            }),
            external: Some(super::external::ExternalAuthority::new(
                domain, clock, accounts, native,
            )),
        })
    }

    #[cfg(test)]
    pub(crate) fn new(store: Arc<dyn CapabilityAuthority>, canvas: Arc<CanvasGrants>) -> Arc<Self> {
        Arc::new(Self {
            store,
            canvas,
            external: None,
            terminal: None,
        })
    }
}

impl CapabilityAuthority for ComposedAuthority {
    fn terminal_for_process(&self, process_id: u32) -> Option<exec_mcp_hub::TerminalScope> {
        self.terminal.as_ref()?.for_process(process_id)
    }
    fn verify_terminal(&self, token: &str) -> Option<exec_mcp_hub::TerminalScope> {
        self.terminal.as_ref()?.verify(token)
    }

    fn still_valid_terminal(&self, scope: &exec_mcp_hub::TerminalScope) -> bool {
        self.terminal
            .as_ref()
            .is_some_and(|authority| authority.valid(scope))
    }

    fn external_session_for_conversation(&self, scope: &ConversationScope) -> Option<String> {
        self.store.external_session_for_conversation(scope)
    }

    fn conversation_metadata(&self, scope: &ConversationScope) -> Option<(String, String)> {
        self.store.conversation_metadata(scope)
    }

    fn external_policy_for_conversation(
        &self,
        scope: &ConversationScope,
    ) -> Option<exec_mcp_protocol::external::ExternalPolicy> {
        self.store.external_policy_for_conversation(scope)
    }

    fn verify_external(
        &self,
        request: &exec_mcp_protocol::external::ExternalRequest,
        token: &str,
    ) -> Option<exec_mcp_hub::ExternalScope> {
        self.external.as_ref()?.verify(request, token)
    }
    fn awaiting_external_native(
        &self,
        request: &exec_mcp_protocol::external::ExternalRequest,
        token: &str,
    ) -> bool {
        self.external
            .as_ref()
            .is_some_and(|authority| authority.awaiting_native(request, token))
    }
    fn still_valid_external(&self, scope: &exec_mcp_hub::ExternalScope) -> bool {
        self.external
            .as_ref()
            .is_some_and(|authority| authority.valid(scope))
    }
    fn session_ended_external(&self, scope: &exec_mcp_hub::ExternalScope) {
        if let Some(authority) = &self.external {
            authority.ended(scope);
        }
    }

    fn permits_canvas_extension(&self, scope: &ConversationScope, writes: bool) -> bool {
        self.store.permits_canvas_extension(scope, writes)
    }

    fn permits_loop_run(&self, scope: &ConversationScope) -> bool {
        self.store.permits_loop_run(scope)
    }

    fn verify(&self, token: &str) -> Option<ConversationScope> {
        self.store.verify(token)
    }

    fn still_valid(&self, scope: &ConversationScope) -> bool {
        self.store.still_valid(scope)
    }

    fn verify_canvas(&self, token: &str) -> Option<CanvasScope> {
        self.canvas.verify_canvas(token)
    }

    fn still_valid_canvas(&self, scope: &CanvasScope) -> bool {
        self.canvas.still_valid_canvas(scope)
    }

    fn session_ended_canvas(&self, scope: &CanvasScope) {
        self.canvas.session_ended_canvas(scope);
    }
}
