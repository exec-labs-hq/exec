//! `orchestration_status`: the roster, the inbox, and the audit stream an agent can read.

use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::{Status, StatusQuery};

impl OrchestrationService {
    /// What the agent behind `conversation_id` sees. Passing `since` acknowledges up to it.
    pub fn status(
        &self,
        conversation_id: &str,
        query: &StatusQuery,
        now_ms: i64,
    ) -> Result<Status, ServiceRefusal> {
        self.ports.runtime.settle_workers();
        self.store
            .orchestration_status(conversation_id, query, now_ms)
    }
}
