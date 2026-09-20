use rusqlite::{params, Transaction, TransactionBehavior};

use super::board::read_goal;
use super::projection_outbox::read_run_for_projection;
use super::{enqueue_goal_projection_in_transaction, enqueue_run_projection_in_transaction};
use crate::store::{db_error, Store};

fn eligible_goal_ids(transaction: &Transaction<'_>, user_id: &str) -> Result<Vec<String>, String> {
    let mut statement = transaction
        .prepare(
            "SELECT goal.id
             FROM goals AS goal
             JOIN repositories AS repository
               ON repository.id=goal.repository_id
              AND repository.user_id=goal.user_id
              AND repository.deleted_at IS NULL
             WHERE goal.user_id=?1 AND goal.organization_id=''
             ORDER BY goal.created_at_ms,goal.id",
        )
        .map_err(db_error)?;
    let rows = statement
        .query_map([user_id], |row| row.get(0))
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

fn eligible_run_ids(transaction: &Transaction<'_>, user_id: &str) -> Result<Vec<String>, String> {
    let mut statement = transaction
        .prepare(
            "SELECT run.id
             FROM runs AS run
             JOIN goals AS goal ON goal.id=run.goal_id
             JOIN repositories AS repository
               ON repository.id=goal.repository_id
              AND repository.user_id=goal.user_id
              AND repository.deleted_at IS NULL
             WHERE run.user_id=?1 AND run.organization_id=''
               AND goal.user_id=?1 AND goal.organization_id=''
             ORDER BY run.created_at_ms,run.id",
        )
        .map_err(db_error)?;
    let rows = statement
        .query_map([user_id], |row| row.get(0))
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

fn require_single_claim(changed: usize) -> Result<(), String> {
    if changed == 1 {
        Ok(())
    } else {
        Err("Goal projection claim changed unexpectedly.".to_string())
    }
}

fn stamp_goal_organization(
    transaction: &Transaction<'_>,
    goal_id: &str,
    user_id: &str,
    organization_id: &str,
) -> Result<(), String> {
    let changed = transaction
        .execute(
            "UPDATE goals SET organization_id=?1
             WHERE id=?2 AND user_id=?3 AND organization_id=''",
            params![organization_id, goal_id, user_id],
        )
        .map_err(db_error)?;
    require_single_claim(changed)
}

fn stamp_run_organization(
    transaction: &Transaction<'_>,
    run_id: &str,
    user_id: &str,
    organization_id: &str,
) -> Result<(), String> {
    let changed = transaction
        .execute(
            "UPDATE runs SET organization_id=?1
             WHERE id=?2 AND user_id=?3 AND organization_id=''",
            params![organization_id, run_id, user_id],
        )
        .map_err(db_error)?;
    require_single_claim(changed)
}

impl Store {
    /// Claim local-only Goal and Run rows after a signed-in session selects an
    /// organization, then enqueue complete current snapshots in that transaction.
    ///
    /// Admission deliberately does not require an organization. This is the later,
    /// authenticated boundary that makes those durable rows eligible for cloud
    /// projection without allowing one user or organization to claim another's work.
    pub fn claim_unassigned_goal_projections(
        &self,
        user_id: &str,
        organization_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        if user_id.is_empty() || organization_id.is_empty() {
            return Ok(0);
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let goal_ids = eligible_goal_ids(&transaction, user_id)?;
        if goal_ids.is_empty() {
            transaction.commit().map_err(db_error)?;
            return Ok(0);
        }
        let run_ids = eligible_run_ids(&transaction, user_id)?;
        for goal_id in &goal_ids {
            stamp_goal_organization(&transaction, goal_id, user_id, organization_id)?;
        }
        for run_id in &run_ids {
            stamp_run_organization(&transaction, run_id, user_id, organization_id)?;
        }
        for goal_id in &goal_ids {
            let goal = read_goal(&transaction, user_id, goal_id)?
                .ok_or_else(|| "Goal is unavailable.".to_string())?;
            enqueue_goal_projection_in_transaction(&transaction, &goal, now_ms)?;
        }
        for run_id in &run_ids {
            let run = read_run_for_projection(&transaction, user_id, run_id)?
                .ok_or_else(|| "Run is unavailable.".to_string())?;
            enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(goal_ids.len())
    }
}
