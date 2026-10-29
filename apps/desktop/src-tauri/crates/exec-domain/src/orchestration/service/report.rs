//! `orchestration_report`: read the whole of a result that was kept as a report.

use super::OrchestrationService;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::ReportPage;

impl OrchestrationService {
    /// One page of report `id`, for the agent behind `conversation_id`. Only an agent of the Run
    /// the report belongs to can read it.
    pub fn report(
        &self,
        conversation_id: &str,
        id: &str,
        offset: usize,
    ) -> Result<ReportPage, ServiceRefusal> {
        self.store.orchestration_report(conversation_id, id, offset)
    }
}
