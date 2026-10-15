//! The hub has ONE authority. Conversation capabilities stay with the Store; Canvas capabilities are
//! answered by the ephemeral registry. No hub trait method is added.

use std::sync::Arc;

use exec_mcp_hub::{CanvasScope, CapabilityAuthority, ConversationScope};

use super::canvas_grants::CanvasGrants;

pub(crate) struct ComposedAuthority {
    store: Arc<dyn CapabilityAuthority>,
    canvas: Arc<CanvasGrants>,
}

impl ComposedAuthority {
    pub(crate) fn new(store: Arc<dyn CapabilityAuthority>, canvas: Arc<CanvasGrants>) -> Arc<Self> {
        Arc::new(Self { store, canvas })
    }
}

impl CapabilityAuthority for ComposedAuthority {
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
