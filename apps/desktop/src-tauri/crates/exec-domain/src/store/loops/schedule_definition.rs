use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::definition_materialization::materialize_loop_definition;
use super::loop_rows::require_live_repository;
use super::schedule::validate_schedule_duration;
use super::{CreateLoop, LoopSchedule};
use crate::loops::{slug_base_from_name, LoopSlug};

const MAX_TITLE_BYTES: usize = 200;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;

impl Store {
    /// Create a recurring Loop and schedule it in one SQLite transaction.
    pub fn create_loop(&self, request: &CreateLoop<'_>) -> Result<LoopSchedule, String> {
        self.create_loop_internal(request, false)
    }

    /// Create a scheduled Loop only after its root `.exec` record is durable.
    pub fn create_loop_with_artifacts(
        &self,
        request: &CreateLoop<'_>,
    ) -> Result<LoopSchedule, String> {
        self.create_loop_internal(request, true)
    }

    fn create_loop_internal(
        &self,
        request: &CreateLoop<'_>,
        materialize_artifacts: bool,
    ) -> Result<LoopSchedule, String> {
        validate_request(request)?;
        let settings = request.settings.normalized();
        settings.validate().map_err(str::to_string)?;
        let schedule_json = request
            .schedule
            .to_json()
            .map_err(|error| error.to_string())?;
        let next_due_at_ms =
            super::schedule::next_due_after_ms(request.schedule, request.state, request.now_ms)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_repository(&transaction, request.user_id, request.repository_id)?;
        let slug = allocate_slug(
            &transaction,
            request.user_id,
            request.repository_id,
            request.goal,
        )?;
        transaction
            .execute(
                "INSERT INTO loops(
                   id,user_id,organization_id,repository_id,slug,name,goal,
                   schedule_json,schedule_state,time_limit_seconds,next_due_at_ms,
                   created_at_ms,updated_at_ms,
                   harness_id,model_id,effort,plan_policy,delete_workspace_on_achieved,
                   isolation_mode,sandbox_profile
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12,?13,?14,?15,?16,?17,?18,?19)",
                params![
                    request.id,
                    request.user_id,
                    request.organization_id,
                    request.repository_id,
                    slug.as_str(),
                    request.name.trim(),
                    request.goal.trim(),
                    schedule_json,
                    request.state.as_str(),
                    request.time_limit_seconds,
                    next_due_at_ms,
                    request.now_ms,
                    settings.harness_id,
                    settings.model_id,
                    settings.effort,
                    settings.plan_policy.as_str(),
                    i64::from(settings.delete_workspace_on_achieved),
                    settings.isolation_mode.as_str(),
                    settings.sandbox_profile,
                ],
            )
            .map_err(db_error)?;
        if materialize_artifacts {
            materialize_loop_definition(
                &transaction,
                request.user_id,
                request.repository_id,
                &slug,
                request.name.trim(),
                request.goal.trim(),
            )?;
        }
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.loop_schedule(request.user_id, request.id)?
            .ok_or_else(|| "Loop schedule was not persisted.".to_string())
    }
}

fn validate_request(request: &CreateLoop<'_>) -> Result<(), String> {
    if request.id.is_empty()
        || request.user_id.is_empty()
        || request.repository_id.is_empty()
        || request.name.trim().is_empty()
        || request.name.len() > MAX_TITLE_BYTES
        || request.goal.trim().is_empty()
        || request.goal.len() > MAX_OBJECTIVE_BYTES
    {
        return Err("Loop schedule input is not valid.".to_string());
    }
    validate_schedule_duration(request.schedule, request.time_limit_seconds)?;
    Ok(())
}

pub(super) fn allocate_slug(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    objective: &str,
) -> Result<LoopSlug, String> {
    let base = slug_base_from_name(objective);
    for suffix in 1..=1_000_000_u32 {
        let candidate = if suffix == 1 {
            base.clone()
        } else {
            format!("{base}-{suffix}")
        };
        let taken: Option<i64> = transaction
            .query_row(
                "SELECT 1 FROM loops WHERE user_id=?1 AND repository_id=?2 AND slug=?3",
                params![user_id, repository_id, candidate],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if taken.is_none() {
            return LoopSlug::parse(&candidate).map_err(|error| error.to_string());
        }
    }
    Err("Loop slug allocation is unavailable.".to_string())
}
