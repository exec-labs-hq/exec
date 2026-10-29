//! A chat's Swarm switch, read and flipped by the person who owns the chat.
//!
//! The same switch is what an agent is held to on every delegation, so the prompt box and the
//! agent can never disagree about whether Swarm is on.

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::store_error;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = &context.principal.user_id;
    match name {
        "orchestration_get_swarm" => {
            let args: ConversationArgs = super::super::support::decode(payload)?;
            let enabled = services
                .store
                .conversation_swarm_enabled(user_id, &args.conversation_id)
                .map_err(store_error)?;
            reply(enabled)
        }
        "orchestration_set_swarm" => {
            let args: SetArgs = super::super::support::decode(payload)?;
            let found = services
                .store
                .set_conversation_swarm_enabled(user_id, &args.conversation_id, args.enabled)
                .map_err(store_error)?;
            if !found {
                return Err(ServiceError::new(
                    "conversation_unavailable",
                    "That chat is unavailable.",
                    false,
                ));
            }
            reply(args.enabled)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}

fn reply(enabled: bool) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(&Switch { enabled })
}

#[derive(Serialize)]
struct Switch {
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ConversationArgs {
    conversation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetArgs {
    conversation_id: String,
    enabled: bool,
}
