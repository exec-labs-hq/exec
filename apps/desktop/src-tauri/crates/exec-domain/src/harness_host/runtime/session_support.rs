//! Conversation binding, command text, and approval helpers.

use super::*;

pub(crate) fn require_writable_transcript(
    runtime: &HarnessHostRuntime,
) -> Result<(), ServiceError> {
    if runtime.commit_health.health() == StorageHealth::Stalled {
        return Err(ServiceError::new(
            "local_storage_slow",
            "Saving is taking longer than usual. Wait for Exec to finish saving, then try again.",
            true,
        ));
    }
    Ok(())
}

/// Admit a conversation operation under its owning thread's shared lease.
/// The first lookup only identifies the gate. The second lookup happens after
/// taking the lease, so a concurrent archive state transition wins cleanly.
pub(crate) async fn active_binding_with_admission(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
) -> Result<(ConversationBinding, OwnedRwLockReadGuard<()>), ServiceError> {
    let store = runtime.store.clone();
    let lookup_user_id = user_id.to_owned();
    let lookup_conversation_id = conversation_id.to_owned();
    let initial = run_ledger(move || {
        store
            .active_conversation_binding(&lookup_user_id, &lookup_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    let admission = runtime
        .admit_thread_execution(user_id, &initial.thread_id)
        .await;
    let store = runtime.store.clone();
    let lookup_user_id = user_id.to_owned();
    let lookup_conversation_id = conversation_id.to_owned();
    let binding = run_ledger(move || {
        store
            .active_conversation_binding(&lookup_user_id, &lookup_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    Ok((binding, admission))
}

/// Produces the transcript text from the native command token the composer
/// selected. The internal adapter ID authorizes execution but must never leak
/// into a person's conversation history.
pub(crate) fn native_command_text(
    command_slash: &str,
    argument_text: Option<&str>,
) -> Result<String, ServiceError> {
    if command_slash.len() < 2
        || command_slash.len() > 256
        || !command_slash.starts_with('/')
        || command_slash.chars().any(char::is_whitespace)
    {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }

    Ok(argument_text.filter(|text| !text.is_empty()).map_or_else(
        || command_slash.to_owned(),
        |text| format!("{command_slash} {text}"),
    ))
}

/// Preserve a person's free-form answer as searchable text when the selected
/// native harness accepts one. Approval selections remain in bounded metadata,
/// because their option ids are adapter protocol rather than conversation text.
pub(crate) fn decision_text(payload_json: &str) -> Option<String> {
    serde_json::from_str::<Value>(payload_json)
        .ok()?
        .get("response")?
        .get("answer")?
        .as_str()
        .filter(|answer| !answer.is_empty())
        .map(ToOwned::to_owned)
}
