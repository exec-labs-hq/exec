use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::require_live_repository;
use super::definition_materialization::materialize_goal_definition;
use super::schedule::validate_schedule_duration;
use super::{enqueue_goal_projection_by_id_in_transaction, CreateScheduledGoal, GoalSchedule};
use crate::goal::{next_goal_key, slug_base_from_objective, GoalSlug, KeyPrefix};

const KEY_PREFIX: &str = "EXE";
const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Create a recurring Goal and schedule it in one SQLite transaction.
    pub fn create_scheduled_goal(
        &self,
        request: &CreateScheduledGoal<'_>,
    ) -> Result<GoalSchedule, String> {
        self.create_scheduled_goal_internal(request, false)
    }

    /// Create a scheduled Goal only after its root `.exec` record is durable.
    pub fn create_scheduled_goal_with_artifacts(
        &self,
        request: &CreateScheduledGoal<'_>,
    ) -> Result<GoalSchedule, String> {
        self.create_scheduled_goal_internal(request, true)
    }

    fn create_scheduled_goal_internal(
        &self,
        request: &CreateScheduledGoal<'_>,
        materialize_artifacts: bool,
    ) -> Result<GoalSchedule, String> {
        validate_request(request)?;
        let schedule_json = request
            .schedule
            .to_json()
            .map_err(|error| error.to_string())?;
        let next_due_at_ms =
            super::schedule::next_due_after_ms(request.schedule, request.state, request.now_ms)?;
        let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_repository(&transaction, request.user_id, request.repository_id)?;
        let slug = allocate_slug(
            &transaction,
            request.user_id,
            request.repository_id,
            request.objective,
        )?;
        let key = next_goal_key(&transaction, request.repository_id, &prefix)
            .map_err(|error| error.to_string())?;
        transaction
            .execute(
                "INSERT INTO goals(
                   id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
                   schedule_json,schedule_state,schedule_max_run_seconds,next_due_at_ms,
                   created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'schedule',?9,?10,?11,?12,?13,?13)",
                params![
                    request.id,
                    request.user_id,
                    request.organization_id,
                    request.repository_id,
                    slug.as_str(),
                    key.as_str(),
                    request.title.trim(),
                    request.objective.trim(),
                    schedule_json,
                    request.state.as_str(),
                    request.max_run_seconds,
                    next_due_at_ms,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        enqueue_goal_projection_by_id_in_transaction(
            &transaction,
            request.user_id,
            request.id,
            request.now_ms,
        )?;
        if materialize_artifacts {
            materialize_goal_definition(
                &transaction,
                request.user_id,
                request.repository_id,
                &slug,
                key.as_str(),
                request.title.trim(),
                request.objective.trim(),
            )?;
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.goal_schedule(request.user_id, request.id)?
            .ok_or_else(|| "Goal schedule was not persisted.".to_string())
    }
}

fn validate_request(request: &CreateScheduledGoal<'_>) -> Result<(), String> {
    if request.id.is_empty()
        || request.user_id.is_empty()
        || request.repository_id.is_empty()
        || request.title.trim().is_empty()
        || request.title.len() > MAX_TITLE_BYTES
        || request.objective.trim().is_empty()
        || request.objective.len() > MAX_OBJECTIVE_BYTES
    {
        return Err("Goal schedule input is not valid.".to_string());
    }
    validate_schedule_duration(request.schedule, request.max_run_seconds)?;
    Ok(())
}

fn allocate_slug(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    objective: &str,
) -> Result<GoalSlug, String> {
    let base = slug_base_from_objective(objective);
    for suffix in 1..=1_000_000_u32 {
        let candidate = if suffix == 1 {
            base.clone()
        } else {
            format!("{base}-{suffix}")
        };
        let taken: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM goals WHERE user_id=?1 AND repository_id=?2 AND slug=?3",
                params![user_id, repository_id, candidate],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if taken.is_none() {
            return GoalSlug::parse(&candidate).map_err(|error| error.to_string());
        }
    }
    Err("Goal slug allocation is unavailable.".to_string())
}
