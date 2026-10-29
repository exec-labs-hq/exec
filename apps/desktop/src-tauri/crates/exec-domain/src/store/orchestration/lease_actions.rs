//! `orchestration_lease`: an agent takes, gives up, or reads the write lease of its own worktree.
//!
//! The lease it holds as a chat or lead is cooperative: Exec cannot see a chat
//! edit a file, so the lease is how it tells writers it is about to. A held lease
//! is refused with its holder and never queued.

use rusqlite::TransactionBehavior;

use super::delegate_prepare::delegating_caller;
use super::lease::{acquire_as_parent, holder, purge_lapsed, release, Holder};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseAction {
    Acquire,
    Release,
    Status,
}

/// Who holds the caller's worktree lease after the action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseState {
    pub worktree_key: String,
    pub holder: Option<Holder>,
    /// Whether the caller is the holder.
    pub mine: bool,
}

impl Store {
    pub fn orchestration_lease(
        &self,
        conversation_id: &str,
        action: LeaseAction,
        now_ms: i64,
    ) -> Result<LeaseState, ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let caller = delegating_caller(&transaction, conversation_id)?;
        let key = caller.worktree_key.clone();
        purge_lapsed(&transaction, now_ms)?;
        let current = match action {
            LeaseAction::Status => holder(&transaction, &key, now_ms)?,
            LeaseAction::Release => release(&transaction, &key, &caller.worker_id, now_ms)?,
            LeaseAction::Acquire => {
                match acquire_as_parent(
                    &transaction,
                    &key,
                    &caller.worker_id,
                    caller.generation,
                    now_ms,
                )? {
                    Ok(taken) => Some(taken),
                    Err(held) => {
                        return Err(ServiceRefusal::new("lease_held")
                            .with("holderPath", held.0.path)
                            .with("worktreeKey", held.0.worktree_key)
                            .with("sinceMs", held.0.acquired_at_ms));
                    }
                }
            }
        };
        transaction.commit().map_err(db_error)?;
        let mine = current
            .as_ref()
            .is_some_and(|h| h.worker_id == caller.worker_id);
        Ok(LeaseState {
            worktree_key: key,
            holder: current,
            mine,
        })
    }
}
