//! Atomic local Loop creation, optionally with its durable root record.

use rusqlite::{params, TransactionBehavior};

use super::super::{db_error, Store};
use super::definition_materialization::materialize_loop_definition;
use super::loop_rows::require_live_repository;
use super::{CreateUnscheduledLoop, LoopRecord};

const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Create a Loop.
    pub fn create_unscheduled_loop(
        &self,
        request: &CreateUnscheduledLoop<'_>,
    ) -> Result<LoopRecord, String> {
        self.create_unscheduled_loop_internal(request, false)
    }

    /// Create a Loop whose root `.exec` record is durable before the definition
    /// becomes visible to the board.
    #[cfg(test)]
    pub fn create_unscheduled_loop_with_artifacts(
        &self,
        request: &CreateUnscheduledLoop<'_>,
    ) -> Result<LoopRecord, String> {
        self.create_unscheduled_loop_internal(request, true)
    }

    fn create_unscheduled_loop_internal(
        &self,
        request: &CreateUnscheduledLoop<'_>,
        materialize_artifacts: bool,
    ) -> Result<LoopRecord, String> {
        validate_request(request)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_repository(&transaction, request.user_id, request.repository_id)?;
        transaction
            .execute(
                "INSERT INTO loops(
                   id,user_id,organization_id,repository_id,slug,name,goal,
                   isolation_mode,sandbox_profile,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,'project_worktree',NULL,?8,?8)",
                params![
                    request.id,
                    request.user_id,
                    request.organization_id,
                    request.repository_id,
                    request.slug.as_str(),
                    request.name,
                    request.goal,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        if materialize_artifacts {
            materialize_loop_definition(
                &transaction,
                request.user_id,
                request.repository_id,
                request.slug,
                request.name,
                request.goal,
            )?;
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.loop_by_id(request.user_id, request.id)?
            .ok_or_else(|| "Loop was not persisted.".to_string())
    }
}

fn validate_request(request: &CreateUnscheduledLoop<'_>) -> Result<(), String> {
    if request.id.is_empty()
        || request.user_id.is_empty()
        || request.repository_id.is_empty()
        || request.name.trim().is_empty()
        || request.name.len() > MAX_TITLE_BYTES
        || request.goal.len() > MAX_OBJECTIVE_BYTES
        || request.goal.trim().is_empty()
    {
        return Err("Loop identity is not valid.".to_string());
    }
    Ok(())
}
