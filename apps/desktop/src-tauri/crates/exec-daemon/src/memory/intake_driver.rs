//! Daemon-owned executor loop for one direct memory intake request.

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use exec_memory_protocol::{IntakeStep, JudgeError, MemoryOp, MemoryResult, RememberOutcome};

use super::provider::MemoryProvider;

impl MemoryProvider {
    pub(super) fn resolved_judge_model(&self) -> Option<String> {
        let judge = self.judge.clone()?;
        tokio::task::block_in_place(|| self.runtime.block_on(judge.resolved_model())).ok()
    }

    pub(super) fn drive_intake(
        &self,
        op: MemoryOp,
        call: &exec_mcp_hub::ToolCall,
    ) -> Result<RememberOutcome, ToolError> {
        self.ensure_oss_enabled()?;
        let context = match &op {
            MemoryOp::IntakePrepare { context, .. } => context.clone(),
            _ => None,
        };
        self.recheck(call)?;
        let mut step = self.query_intake(op)?;
        loop {
            match step {
                IntakeStep::Done { outcome } => return Ok(outcome),
                IntakeStep::NeedsJudge { state, request } => {
                    self.recheck(call)?;
                    self.ensure_oss_enabled()?;
                    if self
                        .external_policy(call)
                        .is_some_and(|policy| !policy.allow_external)
                    {
                        return Err(ToolError::new(
                            ErrorCode::NotAllowed,
                            "This connection does not allow online memory processing.",
                        ));
                    }
                    let result = match self.judge.clone() {
                        Some(judge) => tokio::task::block_in_place(|| {
                            self.runtime.block_on(judge.run(request))
                        }),
                        None => Err(JudgeError::Unavailable),
                    };
                    self.recheck(call)?;
                    step = self.query_intake(MemoryOp::IntakeContinue {
                        state,
                        result,
                        context: context.clone(),
                    })?;
                }
            }
        }
    }

    fn query_intake(&self, op: MemoryOp) -> Result<IntakeStep, ToolError> {
        let result =
            match tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(op))) {
                Ok(result) => result,
                Err(error) if error.code == "conflict" => {
                    return Ok(IntakeStep::Done {
                        outcome: RememberOutcome::Conflict {
                            reason: error.message,
                        },
                    })
                }
                Err(error) => return Err(ToolError::new(ErrorCode::ToolFailed, error.message)),
            };
        match result {
            MemoryResult::IntakeStep(step) => Ok(step),
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }
}
