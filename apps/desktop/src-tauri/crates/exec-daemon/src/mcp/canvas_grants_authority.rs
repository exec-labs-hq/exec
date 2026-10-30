//! The hub-facing half of the Canvas registry: verification and per-call validity (contracts 12.4.2).

use exec_mcp_hub::{CanvasScope, CapabilityAuthority, ConversationScope};

use super::canvas_grants::{capability_id, digest, CanvasGrants};
use exec_domain::harness_host::runtime::CanvasMcpCapabilityPort;

impl CapabilityAuthority for CanvasGrants {
    fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
        false
    }

    /// Conversation capabilities are not served here.
    fn verify(&self, _token: &str) -> Option<ConversationScope> {
        None
    }

    fn still_valid(&self, _scope: &ConversationScope) -> bool {
        false
    }

    fn verify_canvas(&self, token: &str) -> Option<CanvasScope> {
        let sha256 = digest(token);
        let (id, request, expires) = {
            let inner = self.inner.lock().ok()?;
            let entry = inner.entries.iter().find(|entry| entry.sha256 == sha256)?;
            (entry.id, entry.request.clone(), entry.expires_at_ms)
        };
        self.authorized(&request, id, expires, false)
            .then(|| CanvasScope {
                user_id: request.account.user_id,
                account_epoch: request.account.epoch,
                thread_id: request.thread_id,
                project_id: request.project_id,
                run_id: request.run_id,
                harness_session_id: request.harness_session_id,
                capability_id: capability_id(&sha256),
            })
    }

    fn still_valid_canvas(&self, scope: &CanvasScope) -> bool {
        self.entry_for(scope)
            .is_some_and(|(id, request, expires)| self.authorized(&request, id, expires, false))
    }

    fn session_ended_canvas(&self, scope: &CanvasScope) {
        self.revoke_session(&scope.harness_session_id);
    }
}
