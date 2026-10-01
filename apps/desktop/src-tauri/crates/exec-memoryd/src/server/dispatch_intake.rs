//! Socket dispatch for direct memory intake steps.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{MemoryOp, MemoryResult};

use crate::db::DbHandle;
use crate::intake::{intake_continue_with_gate, intake_prepare_with_gate};
use crate::judge::gates::Gates;

pub async fn dispatch_intake_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
    gates: Arc<Gates>,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::IntakePrepare {
            draft,
            actor,
            via,
            decision,
            judge_model,
        } => {
            let step = db
                .with_write(move |conn| {
                    intake_prepare_with_gate(
                        conn,
                        draft,
                        &actor,
                        via,
                        decision,
                        judge_model.as_deref(),
                        &gates,
                    )
                })
                .await?;
            Ok(MemoryResult::IntakeStep(step))
        }
        MemoryOp::IntakeContinue { state, result } => {
            let step = db
                .with_write(move |conn| intake_continue_with_gate(conn, state, result, &gates))
                .await?;
            Ok(MemoryResult::IntakeStep(step))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported intake operation".into(),
        )),
    }
}
