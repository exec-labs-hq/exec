//! Portable Harness Host unary operations.
//!
//! Streaming session commands remain Lane B. Artifact save/open are explicit
//! desktop effects and are dispatched through the shell capability separately.

#[path = "harness/artifacts.rs"]
mod artifacts;
#[path = "harness/conversations.rs"]
mod conversations;
#[path = "harness/discovery.rs"]
mod discovery;
#[path = "harness/personal.rs"]
mod personal;
#[path = "harness/settings.rs"]
mod settings;

use exec_domain::reliability::ServiceError;

use super::support::unsupported;
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "harness_artifact_read_range"
            | "harness_conversation_engine_update"
            | "harness_conversation_open"
            | "harness_conversation_rename"
            | "harness_personal_identity_get"
            | "harness_personal_identity_update"
            | "harness_personal_engine_update"
            | "harness_personal_destination_page"
            | "harness_personal_bot_create"
            | "harness_conversation_snapshot"
            | "harness_install_agent"
            | "harness_inventory"
            | "harness_item_artifacts"
            | "harness_item_content_blocks"
            | "harness_models"
            | "harness_set_api_key"
            | "harness_set_enabled"
            | "harness_set_executable_path"
            | "harness_start_sign_in"
            | "harness_thread_conversation_page"
            | "harness_thread_current_conversations"
            | "harness_thread_restore"
            | "harness_transcript_integrity"
            | "harness_verify_connection"
            | "harness_voice_task_digest"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user_id = context.principal.user_id.clone();
    match name {
        "harness_artifact_read_range" => artifacts::read_range(services, user_id, payload),
        "harness_inventory" => discovery::inventory(services, user_id, payload),
        "harness_models" => discovery::models(services, user_id, payload),
        "harness_transcript_integrity" => discovery::transcript_integrity(services, user_id),
        "harness_thread_conversation_page" => conversations::page(services, user_id, payload),
        "harness_conversation_engine_update" => {
            conversations::engine_update(services, user_id, payload)
        }
        "harness_conversation_rename" => conversations::rename(services, user_id, payload),
        "harness_personal_identity_get" => personal::get(services, user_id, payload),
        "harness_personal_identity_update" => personal::update(services, user_id, payload),
        "harness_personal_engine_update" => personal::engine(services, user_id, payload),
        "harness_personal_destination_page" => personal::page(services, user_id, payload),
        "harness_personal_bot_create" => personal::create(services, user_id, payload),
        "harness_thread_current_conversations" => {
            conversations::current(services, user_id, payload)
        }
        "harness_thread_restore" => conversations::restore(services, user_id, payload),
        "harness_voice_task_digest" => conversations::voice_digest(services, user_id, payload),
        "harness_conversation_open" => conversations::open(services, user_id, payload),
        "harness_conversation_snapshot" => conversations::snapshot(services, user_id, payload),
        "harness_item_content_blocks" => conversations::content_blocks(services, user_id, payload),
        "harness_item_artifacts" => conversations::item_artifacts(services, user_id, payload),
        "harness_install_agent" => settings::install_agent(services, payload),
        "harness_set_api_key" => settings::set_api_key(services, user_id, payload),
        "harness_set_enabled" => settings::set_enabled(services, user_id, payload),
        "harness_set_executable_path" => settings::set_executable_path(services, user_id, payload),
        "harness_start_sign_in" => settings::start_sign_in(services, user_id, payload),
        "harness_verify_connection" => settings::verify_connection(services, user_id, payload),
        other => Err(unsupported(other)),
    }
}
