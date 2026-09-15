//! Native-session validation and failed-turn settlement.

use super::*;

pub(crate) fn ensure_ready_binding(
    ready: &SessionReadyResult,
    expected_conversation_id: &str,
    expected_harness_id: &str,
) -> Result<(), ServiceError> {
    if ready.binding.session_id != expected_conversation_id
        || ready.binding.harness_id.0 != expected_harness_id
    {
        return Err(ServiceError::new(
            "harness_response_invalid",
            "The coding agent returned an invalid session.",
            true,
        ));
    }
    Ok(())
}

pub(crate) async fn mark_conversation_failed(
    store: Arc<Store>,
    user_id: String,
    conversation_id: String,
) {
    let _ = run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &conversation_id,
            ConversationState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

pub(crate) async fn complete_failed_turn(store: Arc<Store>, turn_id: String) {
    let _ = run_ledger(move || {
        store.complete_turn(
            &turn_id,
            TurnTerminalState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

pub(crate) fn unexpected_response() -> ServiceError {
    ServiceError::new(
        "harness_response_invalid",
        "The coding agent returned an invalid response.",
        true,
    )
}
