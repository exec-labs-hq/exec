//! Post-commit effects reuse the ordinary finalization path after atomic initial failure.
use super::{Finalized, OrchestrationService};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::InitialPromptFailure;

impl OrchestrationService {
    pub fn fail_initial_worker_prompt(
        &self,
        failure: InitialPromptFailure<'_>,
    ) -> Result<Finalized, ServiceRefusal> {
        let worker = failure.worker_id;
        let now = failure.now_ms;
        let context = self
            .store
            .orchestration_worker_context(worker)?
            .ok_or_else(|| ServiceRefusal::new("not_found"))?;
        if !self.store.fail_initial_worker_prompt(failure)? {
            return Ok(Finalized::default());
        }
        self.finish_finalization(worker, context, true, now)
    }
}
