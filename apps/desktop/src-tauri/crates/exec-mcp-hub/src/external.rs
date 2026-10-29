//! Verified external registration/session identity. No caller chooses these fields.
use exec_mcp_protocol::external::ExternalPolicy;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExternalScope {
    pub connection_id: String,
    pub user_id: String,
    pub organization_id: String,
    pub account_epoch: u64,
    pub grant_revision: u64,
    pub session_id: String,
    pub thread_id: String,
    pub project_id: String,
    pub workspace_path: String,
    pub run_id: Option<String>,
    pub policy: ExternalPolicy,
    pub expires_at_ms: i64,
}

/// Admission may allocate a durable session before a socket writer is ready.
/// Always retire that owner, including setup failure and unwind.
pub(crate) struct ExternalSessionGuard {
    authority: std::sync::Arc<dyn crate::CapabilityAuthority>,
    scope: ExternalScope,
}
impl ExternalSessionGuard {
    pub(crate) fn new(
        principal: &crate::Principal,
        authority: Option<&std::sync::Arc<dyn crate::CapabilityAuthority>>,
    ) -> Option<Self> {
        let crate::Principal::ExternalClient(scope) = principal else {
            return None;
        };
        Some(Self {
            authority: authority?.clone(),
            scope: scope.clone(),
        })
    }
}
impl Drop for ExternalSessionGuard {
    fn drop(&mut self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            self.authority.session_ended_external(&self.scope);
        }));
    }
}
