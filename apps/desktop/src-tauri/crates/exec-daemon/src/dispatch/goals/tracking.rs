use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: GoalTrackConversationArgs = decode(payload)?;
    let tracked = services
        .store
        .track_conversation_goal(
            &context.principal.user_id,
            &args.conversation_id,
            services.now_ms(),
        )
        .map_err(track_error)?;
    to_json(&tracked)
}

fn track_error(error: String) -> ServiceError {
    match error.as_str() {
        "Conversation is unavailable." => ServiceError::new(
            "conversation_unavailable",
            "That conversation is unavailable.",
            false,
        ),
        "Goal artifacts are unavailable." => ServiceError::new(
            "goal_artifacts_unavailable",
            "This Goal could not be recorded. Try again.",
            true,
        ),
        _ => ServiceError::new(
            "goals_unavailable",
            "Goal data is unavailable right now. Try again.",
            true,
        ),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalTrackConversationArgs {
    conversation_id: String,
}

#[cfg(test)]
mod tests {
    use super::GoalTrackConversationArgs;

    #[test]
    fn tracking_request_is_strict() {
        assert!(
            serde_json::from_value::<GoalTrackConversationArgs>(serde_json::json!({
                "conversation_id": "conversation-1"
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<GoalTrackConversationArgs>(serde_json::json!({
                "conversation_id": "conversation-1", "objective": "must come from durable history"
            }))
            .is_err()
        );
    }
}
