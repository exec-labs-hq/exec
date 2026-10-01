//! Exact-match L5 outcomes that must share curation's terminal transaction.

use exec_memory_protocol::{Actor, MemoryDraft, MemoryStatus, RememberOutcome, Via};
use rusqlite::Transaction;

use crate::db::queries_memory_intake::{
    block_archived_memory_in_transaction, confirm_memory_in_transaction,
};

use super::similar;
use exec_memory_protocol::errors::MemoryProtocolError;

/// Applies L5's exact-match rules before a scan lesson can become a candidate.
pub(crate) fn apply_exact_outcome(
    tx: &Transaction<'_>,
    draft: &MemoryDraft,
    actor: &Actor,
) -> Result<Option<RememberOutcome>, MemoryProtocolError> {
    let Some(exact) = similar::exact_memory(tx, draft)? else {
        return Ok(None);
    };
    let outcome = match exact.status {
        MemoryStatus::Active => {
            confirm_memory_in_transaction(tx, &exact.id, actor, Via::ScanReview)?;
            RememberOutcome::Confirmed {
                memory_id: exact.id,
            }
        }
        MemoryStatus::Archived => {
            let blocked =
                block_archived_memory_in_transaction(tx, &exact.id, actor, Via::ScanReview)?;
            RememberOutcome::BlockedArchived {
                memory_id: blocked.id,
                archived_at: blocked.archived_at.unwrap_or(blocked.updated_at),
            }
        }
        MemoryStatus::Superseded => unreachable!("exact query excludes superseded"),
    };
    Ok(Some(outcome))
}
