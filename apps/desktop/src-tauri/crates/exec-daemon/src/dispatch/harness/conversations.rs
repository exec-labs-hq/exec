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
mod tests {
    use super::{decode, SnapshotArgs, VoiceDigestArgs};

    #[test]
    fn desktop_conversation_snapshots_use_the_established_snake_case_keys() {
        let args: SnapshotArgs = decode(serde_json::json!({
            "conversation_id": "conversation-1",
            "after_sequence": 42,
            "before_sequence": null,
            "limit": 100,
        }))
        .expect("the desktop conversation snapshot must decode");

        assert_eq!(args.conversation_id, "conversation-1");
        assert_eq!(args.after_sequence, Some(42));
        assert!(decode::<SnapshotArgs>(serde_json::json!({
            "conversationId": "conversation-1"
        }))
        .is_err());
    }

    // Wrong outcome: a caller naming whose tasks to read. The person always comes from the authenticated
    // transport, so a payload carrying one is refused rather than trusted.
    #[test]
    fn the_voice_digest_takes_only_an_optional_task_name_and_never_a_person() {
        assert_eq!(
            decode::<VoiceDigestArgs>(serde_json::json!({}))
                .unwrap()
                .about,
            None
        );
        let named = decode::<VoiceDigestArgs>(serde_json::json!({ "about": "billing" })).unwrap();
        assert_eq!(named.about.as_deref(), Some("billing"));
        for smuggled in [
            serde_json::json!({ "user_id": "someone-else" }),
            serde_json::json!({ "about": "x", "limit": 500 }),
        ] {
            assert!(decode::<VoiceDigestArgs>(smuggled).is_err());
        }
    }
}
