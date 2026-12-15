use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::services::Services;

pub(super) fn page(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: PageArgs = decode(payload)?;
    to_json(&services.runtime.block_on(
        operations::conversations::harness_thread_conversation_page(
            services.harness.clone(),
            user_id,
            args.thread_id,
            args.cursor,
            args.limit,
        ),
    )?)
}

pub(super) fn engine_update(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: EngineUpdateArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::conversation_engine::update(
                services.harness.clone(),
                user_id,
                operations::conversation_engine::ConversationEngineUpdate {
                    conversation_id: args.conversation_id,
                    harness_id: args.harness_id,
                    model_id: args.model_id,
                },
            ))?,
    )
}

pub(super) fn rename(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: RenameArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::conversations::harness_conversation_rename(
                services.harness.clone(),
                user_id,
                args.conversation_id,
                args.title,
            ))?,
    )
}

pub(super) fn current(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ThreadArgs = decode(payload)?;
    to_json(&services.runtime.block_on(
        operations::conversations::harness_thread_current_conversations(
            services.harness.clone(),
            user_id,
            args.thread_id,
        ),
    )?)
}

pub(super) fn voice_digest(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: VoiceDigestArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::conversations::harness_voice_task_digest(
                services.harness.clone(),
                user_id,
                args.about,
            ))?,
    )
}

pub(super) fn restore(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ThreadArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::conversations::harness_thread_restore(
                services.harness.clone(),
                user_id,
                args.thread_id,
            ))?,
    )
}

pub(super) fn open(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ConversationArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::conversations::harness_conversation_open(
                services.harness.clone(),
                user_id,
                args.conversation_id,
            ))?,
    )
}

pub(super) fn snapshot(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: SnapshotArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::transcript::harness_conversation_snapshot(
                services.harness.clone(),
                user_id,
                args.conversation_id,
                args.after_sequence,
                args.before_sequence,
                args.limit,
            ))?,
    )
}

pub(super) fn content_blocks(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ContentBlocksArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::transcript::harness_item_content_blocks(
                services.harness.clone(),
                user_id,
                args.item_id,
                args.after_ordinal,
                args.limit,
            ))?,
    )
}

pub(super) fn item_artifacts(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ItemArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::transcript::harness_item_artifacts(
                services.harness.clone(),
                user_id,
                args.item_id,
            ))?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PageArgs {
    thread_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct EngineUpdateArgs {
    conversation_id: String,
    harness_id: String,
    #[serde(default)]
    model_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RenameArgs {
    conversation_id: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct VoiceDigestArgs {
    /// What the person said the task is about, if they named one.
    #[serde(default)]
    about: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ThreadArgs {
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ConversationArgs {
    conversation_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SnapshotArgs {
    conversation_id: String,
    after_sequence: Option<i64>,
    before_sequence: Option<i64>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ContentBlocksArgs {
    item_id: String,
    after_ordinal: Option<i64>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ItemArgs {
    item_id: String,
}

#[cfg(test)]
#[path = "conversations_tests.rs"]
mod tests;
