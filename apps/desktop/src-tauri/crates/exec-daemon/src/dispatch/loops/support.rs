//! Shared authorization and input rules for Loop commands.

use exec_domain::loops::schedule::{self, ResolvedSchedule};
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{LoopState, LoopType, Schedule};
use exec_domain::VerifiedPrincipal;
use serde::Deserialize;

use crate::services::Services;

const MAX_NAME_BYTES: usize = 120;
const MAX_OBJECTIVE_BYTES: usize = 16 * 1024;
const MIN_RUN_SECONDS: i64 = 60;
const MAX_RUN_SECONDS: i64 = 24 * 60 * 60;

pub(super) struct Scope {
    pub(super) user_id: String,
    pub(super) organization_id: String,
}

pub(super) fn viewer(principal: &VerifiedPrincipal) -> Option<Scope> {
    principal
        .organization_id
        .as_ref()
        .map(|organization_id| Scope {
            user_id: principal.user_id.clone(),
            organization_id: organization_id.clone(),
        })
}

pub(super) fn session(principal: &VerifiedPrincipal) -> Result<Scope, ServiceError> {
    viewer(principal).ok_or_else(|| {
        ServiceError::new(
            "organization_required",
            "Choose a workspace before working on Loops.",
            false,
        )
    })
}

pub(super) fn guard_loop(
    services: &Services,
    scope: &Scope,
    loop_id: &str,
) -> Result<(), ServiceError> {
    match services
        .store
        .loop_organization(&scope.user_id, loop_id)
        .map_err(store_error)?
    {
        Some(organization_id) if organization_id == scope.organization_id => Ok(()),
        _ => Err(out_of_scope()),
    }
}

pub(super) fn guard_run(
    services: &Services,
    scope: &Scope,
    run_id: &str,
) -> Result<(), ServiceError> {
    match services
        .store
        .run_organization(&scope.user_id, run_id)
        .map_err(store_error)?
    {
        Some(organization_id) if organization_id == scope.organization_id => Ok(()),
        _ => Err(out_of_scope()),
    }
}

pub(super) fn store_error(message: String) -> ServiceError {
    ServiceError::new("loop_unavailable", message, false)
}

pub(super) fn invalid(message: &str) -> ServiceError {
    ServiceError::new("invalid_request", message, false)
}

fn out_of_scope() -> ServiceError {
    ServiceError::new("not_found", "That Loop is unavailable.", false)
}

/// What the renderer may provide when it defines a Loop.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LoopDefinitionInput {
    pub(super) project_id: String,
    pub(super) name: String,
    pub(super) objective: String,
    #[serde(rename = "type")]
    pub(super) loop_type: String,
    pub(super) schedule: Option<Schedule>,
    pub(super) max_run_seconds: i64,
}

pub(super) fn validate(
    input: &LoopDefinitionInput,
) -> Result<(LoopType, Option<Schedule>), ServiceError> {
    if input.name.trim().is_empty() || input.name.len() > MAX_NAME_BYTES {
        return Err(invalid("Give this Loop a shorter name."));
    }
    if input.objective.trim().is_empty() || input.objective.len() > MAX_OBJECTIVE_BYTES {
        return Err(invalid("Describe what this Loop should do."));
    }
    if !(MIN_RUN_SECONDS..=MAX_RUN_SECONDS).contains(&input.max_run_seconds) {
        return Err(invalid(
            "Choose a time limit between 1 minute and 24 hours.",
        ));
    }
    match input.loop_type.as_str() {
        "goal" if input.schedule.is_none() => Ok((LoopType::Goal, None)),
        "goal" => Err(invalid("A goal Loop does not have a schedule.")),
        "scheduled" => {
            let schedule = input
                .schedule
                .clone()
                .ok_or_else(|| invalid("Choose when this Loop should run."))?;
            ResolvedSchedule::parse(&schedule)
                .map_err(|_| invalid("Choose a valid time and time zone."))?;
            if input.max_run_seconds >= schedule::shortest_interval_seconds(schedule.weekdays) {
                return Err(invalid(
                    "Shorten the time limit so it finishes before the next run is due.",
                ));
            }
            Ok((LoopType::Scheduled, Some(schedule)))
        }
        _ => Err(invalid("That kind of Loop is not available yet.")),
    }
}

pub(super) fn state(value: Option<&str>) -> Result<Option<LoopState>, ServiceError> {
    match value {
        None => Ok(None),
        Some("enabled") => Ok(Some(LoopState::Enabled)),
        Some("paused") => Ok(Some(LoopState::Paused)),
        Some(_) => Err(invalid("That Loop state is not available.")),
    }
}
