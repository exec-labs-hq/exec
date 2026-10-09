//! Socket dispatch for direct memory intake steps.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{MemoryOp, MemoryResult};

use crate::db::DbHandle;
use crate::intake::checked;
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
            context,
        } => {
            let step = db
                .with_write(move |conn| {
                    checked::prepare(
                        conn,
                        draft,
                        &actor,
                        via,
                        decision,
                        judge_model.as_deref(),
                        &gates,
                        context,
                    )
                })
                .await;
            let step = match step {
                Ok(step) => step,
                Err(error) => checked::failure(error)?,
            };
            Ok(MemoryResult::IntakeStep(step))
        }
        MemoryOp::IntakeContinue {
            state,
            result,
            context,
        } => {
            let step = db
                .with_write(move |conn| checked::finish(conn, state, result, &gates, context))
                .await;
            let step = match step {
                Ok(step) => step,
                Err(error) => checked::failure(error)?,
            };
            Ok(MemoryResult::IntakeStep(step))
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported intake operation".into(),
        )),
    }
}
