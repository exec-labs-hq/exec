//! Owner-scoped Goal archive.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::mutation_error;
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "goal_archive" => archive(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn archive(
    services: &Services,
    context: &RequestContext,
    args: GoalArchiveArgs,
) -> Result<serde_json::Value, ServiceError> {
    let goal = services
        .store
        .archive_goal(
            &context.principal.user_id,
            &args.goal_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(mutation_error)?;
    to_json(&goal)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalArchiveArgs {
    goal_id: String,
    expected_version: i64,
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;

    use super::GoalArchiveArgs;

    fn rejects_unknown<T: DeserializeOwned>(value: serde_json::Value) {
        assert!(serde_json::from_value::<T>(value).is_err());
    }

    #[test]
    fn archive_request_is_strict() {
        assert!(
            serde_json::from_value::<GoalArchiveArgs>(serde_json::json!({
                "goal_id": "goal-1", "expected_version": 1
            }))
            .is_ok()
        );
        rejects_unknown::<GoalArchiveArgs>(serde_json::json!({
            "goal_id": "goal-1", "expected_version": 1, "force": true
        }));
    }
}
