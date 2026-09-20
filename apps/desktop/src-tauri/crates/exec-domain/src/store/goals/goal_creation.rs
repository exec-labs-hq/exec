//! Atomic local Goal creation, optionally with its durable root record.

use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::require_live_repository;
use super::definition_materialization::materialize_goal_definition;
use super::{enqueue_goal_projection_by_id_in_transaction, CreateGoal, GoalRecord};
use crate::goal::{next_goal_key, KeyPrefix};

const KEY_PREFIX: &str = "EXE";
const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Create a Goal and allocate its repository-visible key atomically.
    pub fn create_goal(&self, request: &CreateGoal<'_>) -> Result<GoalRecord, String> {
        self.create_goal_internal(request, false)
    }

    /// Create a Goal whose root `.exec` record is durable before the definition
    /// becomes visible to the board.
    pub fn create_goal_with_artifacts(
        &self,
        request: &CreateGoal<'_>,
    ) -> Result<GoalRecord, String> {
        self.create_goal_internal(request, true)
    }

    fn create_goal_internal(
        &self,
        request: &CreateGoal<'_>,
        materialize_artifacts: bool,
    ) -> Result<GoalRecord, String> {
        validate_request(request)?;
        let prefix = KeyPrefix::parse(KEY_PREFIX).map_err(|error| error.to_string())?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_repository(&transaction, request.user_id, request.repository_id)?;
        let key = next_goal_key(&transaction, request.repository_id, &prefix)
            .map_err(|error| error.to_string())?;
        transaction
            .execute(
                "INSERT INTO goals(
                   id,user_id,organization_id,repository_id,slug,key,title,objective,origin,
                   created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)",
                params![
                    request.id,
                    request.user_id,
                    request.organization_id,
                    request.repository_id,
                    request.slug.as_str(),
                    key.as_str(),
                    request.title,
                    request.objective,
                    request.origin.as_str(),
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
                request.slug,
                key.as_str(),
                request.title,
                request.objective,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.goal(request.user_id, request.id)?
            .ok_or_else(|| "Goal was not persisted.".to_string())
    }
}

fn validate_request(request: &CreateGoal<'_>) -> Result<(), String> {
    if request.id.is_empty()
        || request.user_id.is_empty()
        || request.repository_id.is_empty()
        || request.title.trim().is_empty()
        || request.title.len() > MAX_TITLE_BYTES
        || request.objective.len() > MAX_OBJECTIVE_BYTES
        || request.objective.trim().is_empty()
    {
        return Err("Goal identity is not valid.".to_string());
    }
    Ok(())
}
