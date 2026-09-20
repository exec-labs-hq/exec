use rusqlite::{params, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::read_goal;
use super::{enqueue_goal_projection_in_transaction, GoalPatch, GoalRecord};

const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;
const MAX_PLAN_ID_BYTES: usize = 256;

fn mutable_goal(
    transaction: &Transaction<'_>,
    user_id: &str,
    goal_id: &str,
    expected_version: i64,
) -> Result<GoalRecord, String> {
    let goal = read_goal(transaction, user_id, goal_id)?
        .ok_or_else(|| "Goal is unavailable.".to_string())?;
    if goal.archived_at_ms.is_some() {
        return Err("Goal is unavailable.".to_string());
    }
    if goal.version != expected_version {
        return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
    }
    Ok(goal)
}

fn updated_goal(
    transaction: &Transaction<'_>,
    user_id: &str,
    goal_id: &str,
) -> Result<GoalRecord, String> {
    read_goal(transaction, user_id, goal_id)?.ok_or_else(|| "Goal was not persisted.".to_string())
}

impl Store {
    /// Apply a versioned Goal edit. The derived lane is intentionally absent.
    pub fn update_goal(
        &self,
        user_id: &str,
        goal_id: &str,
        expected_version: i64,
        patch: &GoalPatch<'_>,
        now_ms: i64,
    ) -> Result<GoalRecord, String> {
        if patch.is_empty() {
            return Err("Goal update has no changes.".to_string());
        }
        if patch
            .title
            .is_some_and(|title| title.trim().is_empty() || title.len() > MAX_TITLE_BYTES)
        {
            return Err("Goal title is not valid.".to_string());
        }
        if patch.objective.is_some_and(|objective| {
            objective.trim().is_empty() || objective.len() > MAX_OBJECTIVE_BYTES
        }) {
            return Err("Goal objective is not valid.".to_string());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = mutable_goal(&transaction, user_id, goal_id, expected_version)?;
        let changed = transaction
            .execute(
                "UPDATE goals
                 SET title=?3,objective=?4,priority=?5,version=version+1,updated_at_ms=?6
                 WHERE id=?1 AND user_id=?2 AND version=?7 AND archived_at_ms IS NULL",
                params![
                    goal_id,
                    user_id,
                    patch.title.unwrap_or(&current.title),
                    patch.objective.unwrap_or(&current.objective),
                    patch.priority.unwrap_or(current.priority).as_str(),
                    now_ms,
                    expected_version,
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        let goal = updated_goal(&transaction, user_id, goal_id)?;
        enqueue_goal_projection_in_transaction(&transaction, &goal, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(goal)
    }

    /// Archive a Goal without deleting its durable Run history.
    pub fn archive_goal(
        &self,
        user_id: &str,
        goal_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<GoalRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        mutable_goal(&transaction, user_id, goal_id, expected_version)?;
        let changed = transaction
            .execute(
                "UPDATE goals
                 SET archived_at_ms=?3,updated_at_ms=?3,version=version+1
                 WHERE id=?1 AND user_id=?2 AND version=?4 AND archived_at_ms IS NULL",
                params![goal_id, user_id, now_ms, expected_version],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        let goal = updated_goal(&transaction, user_id, goal_id)?;
        enqueue_goal_projection_in_transaction(&transaction, &goal, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(goal)
    }

    /// Attach a locally-known plan id without depending on a cloud projection.
    pub fn attach_goal_plan(
        &self,
        user_id: &str,
        goal_id: &str,
        expected_version: i64,
        plan_id: &str,
        now_ms: i64,
    ) -> Result<GoalRecord, String> {
        if plan_id.is_empty() || plan_id.len() > MAX_PLAN_ID_BYTES {
            return Err("Plan identity is not valid.".to_string());
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        mutable_goal(&transaction, user_id, goal_id, expected_version)?;
        let changed = transaction
            .execute(
                "UPDATE goals
                 SET plan_id=?3,version=version+1,updated_at_ms=?4
                 WHERE id=?1 AND user_id=?2 AND version=?5 AND archived_at_ms IS NULL",
                params![goal_id, user_id, plan_id, now_ms, expected_version],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("This Goal changed since you loaded it. Reload and try again.".to_string());
        }
        let goal = updated_goal(&transaction, user_id, goal_id)?;
        enqueue_goal_projection_in_transaction(&transaction, &goal, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(goal)
    }
}
