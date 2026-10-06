//! Owner-scoped Loop schedule definition reads.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::storage_error;
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let _: LoopScheduleListArgs = decode(payload)?;
    let definitions = services
        .store
        .loop_schedule_definitions(&context.principal.user_id)
        .map_err(storage_error)?;
    to_json(&definitions)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
struct LoopScheduleListArgs {}

#[cfg(test)]
mod tests {
    use super::LoopScheduleListArgs;

    #[test]
    fn schedule_list_rejects_unexpected_filters() {
        assert!(serde_json::from_value::<LoopScheduleListArgs>(serde_json::json!({})).is_ok());
        assert!(
            serde_json::from_value::<LoopScheduleListArgs>(serde_json::json!({
                "organization_id": "must-not-filter-local-work"
            }))
            .is_err()
        );
    }
}
