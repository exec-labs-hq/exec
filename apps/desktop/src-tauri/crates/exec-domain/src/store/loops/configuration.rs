//! One atomic save boundary for scheduled and manually started Loop definitions.
use super::super::{db_error, Store};
use super::definition_materialization::materialize_loop_definition;
use super::loop_rows::{read_loop, require_live_repository};
use super::mcp_grants::{insert_initial_grants, InitialLoopMcpGrant, INVALID_GRANT};
use super::schedule::{next_due_after_ms, settings_from_row, validate_schedule_duration};
use super::schedule_definition::allocate_slug;
use super::LoopRecord;
use crate::loops::schedule::{Schedule, ScheduleState};
use crate::loops::settings::LoopSettings;
use rusqlite::{params, TransactionBehavior};

pub struct SaveDefinition<'a> {
    pub user_id: &'a str,
    pub loop_id: &'a str,
    pub repository_id: Option<&'a str>,
    pub expected_version: Option<i64>,
    pub name: &'a str,
    pub goal: &'a str,
    pub schedule: Option<&'a Schedule>,
    pub state: ScheduleState,
    pub time_limit_seconds: i64,
    pub settings: Option<&'a LoopSettings>,
    /// Missing preserves the existing reference; Some(None) removes it.
    pub plan_ref: Option<Option<&'a str>>,
    pub now_ms: i64,
}

impl Store {
    pub fn save_loop_definition(&self, request: &SaveDefinition<'_>) -> Result<LoopRecord, String> {
        self.save_loop_definition_with_initial_grants(request, &[])
    }

    pub fn save_loop_definition_with_initial_grants(
        &self,
        request: &SaveDefinition<'_>,
        initial_grants: &[InitialLoopMcpGrant],
    ) -> Result<LoopRecord, String> {
        if request.expected_version.is_some() && !initial_grants.is_empty() {
            return Err(INVALID_GRANT.into());
        }
        if request.name.trim().is_empty()
            || request.name.len() > 200
            || request.goal.trim().is_empty()
            || request.goal.len() > 16 * 1024
        {
            return Err("Loop schedule input is not valid.".into());
        }
        if !(60..=28800).contains(&request.time_limit_seconds) {
            return Err("Loop schedule duration is not valid.".into());
        }
        let (schedule_json, state, next_due) = match request.schedule {
            Some(schedule) => {
                validate_schedule_duration(schedule, request.time_limit_seconds)?;
                (
                    Some(schedule.to_json().map_err(|e| e.to_string())?),
                    Some(request.state.as_str()),
                    next_due_after_ms(schedule, request.state, request.now_ms)?,
                )
            }
            None => (None, None, None),
        };
        if let Some(Some(folder)) = request.plan_ref {
            let repository = match request.expected_version {
                Some(_) => {
                    self.loop_by_id(request.user_id, request.loop_id)?
                        .ok_or("Loop is unavailable.")?
                        .repository_id
                }
                None => request
                    .repository_id
                    .ok_or("Repository is unavailable.")?
                    .to_string(),
            };
            self.validate_loop_plan(request.user_id, &repository, folder)?;
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, request.user_id, request.loop_id)?
            .filter(|r| r.archived_at_ms.is_none());
        let (repository_id, slug, settings, previous_plan) = if let Some(version) =
            request.expected_version
        {
            let current = current.ok_or("Loop is unavailable.")?;
            if current.version != version {
                return Err("This Loop changed since you loaded it. Reload and try again.".into());
            }
            let (settings,plan) = transaction.query_row(
                "SELECT harness_id,model_id,effort,plan_policy,delete_workspace_on_achieved,isolation_mode,sandbox_profile,plan_ref FROM loops WHERE id=?1 AND user_id=?2",
                params![request.loop_id,request.user_id],|row|Ok((settings_from_row(row,0)?,row.get::<_,Option<String>>(7)?))).map_err(db_error)?;
            (current.repository_id, current.slug, settings, plan)
        } else {
            if current.is_some() {
                return Err("Loop already exists.".into());
            }
            let repository = request.repository_id.ok_or("Repository is unavailable.")?;
            require_live_repository(&transaction, request.user_id, repository)?;
            (
                repository.to_string(),
                allocate_slug(&transaction, request.user_id, repository, request.goal)?,
                LoopSettings::default(),
                None,
            )
        };
        let settings = request.settings.unwrap_or(&settings).normalized();
        settings.validate().map_err(str::to_string)?;
        if settings
            .harness_id
            .as_deref()
            .is_some_and(|id| !crate::sessions::requirements::supports_exec_mcp(id))
        {
            return Err("Loop settings are not valid.".into());
        }
        let plan = request
            .plan_ref
            .map(|p| p.map(str::to_string))
            .unwrap_or(previous_plan);
        if let Some(folder) = plan.as_deref() {
            if settings.plan_policy != crate::loops::settings::PlanPolicy::None
                || !(6..=54).contains(&folder.len())
            {
                return Err("Loop settings are not valid.".into());
            }
        }
        if request.expected_version.is_none() {
            transaction.execute("INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms) VALUES(?1,?2,'',?3,?4,?5,?6,?7,?7)",params![request.loop_id,request.user_id,repository_id,slug.as_str(),request.name.trim(),request.goal.trim(),request.now_ms]).map_err(db_error)?;
            insert_initial_grants(
                &transaction,
                request.user_id,
                request.loop_id,
                initial_grants,
                request.now_ms,
            )?;
            materialize_loop_definition(
                &transaction,
                request.user_id,
                &repository_id,
                &slug,
                request.name.trim(),
                request.goal.trim(),
            )?;
        }
        transaction.execute(
            "UPDATE loops SET name=?3,goal=?4,schedule_json=?5,schedule_state=?6,time_limit_seconds=?7,next_due_at_ms=?8,schedule_cursor_ms=NULL,
             harness_id=?9,model_id=?10,effort=?11,plan_policy=?12,delete_workspace_on_achieved=?13,isolation_mode=?14,sandbox_profile=?15,plan_ref=?16,
             pause_source=CASE WHEN ?6='paused' THEN COALESCE(pause_source,'user') END,
             pause_reason=CASE WHEN ?6='paused' THEN pause_reason END,paused_pursuit_id=CASE WHEN ?6='paused' THEN paused_pursuit_id END,
             version=version+?17,updated_at_ms=?18 WHERE id=?1 AND user_id=?2",
            params![request.loop_id,request.user_id,request.name.trim(),request.goal.trim(),schedule_json,state,request.time_limit_seconds,next_due,
                settings.harness_id,settings.model_id,settings.effort,settings.plan_policy.as_str(),i64::from(settings.delete_workspace_on_achieved),
                settings.isolation_mode.as_str(),settings.sandbox_profile,plan,
                i64::from(request.expected_version.is_some()),request.now_ms]).map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        drop(connection);
        self.loop_by_id(request.user_id, request.loop_id)?
            .ok_or("Loop is unavailable.".into())
    }
}
