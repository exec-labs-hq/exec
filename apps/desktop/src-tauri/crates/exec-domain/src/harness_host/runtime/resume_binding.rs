//! Persistence and refresh after a successful native resume.

use super::*;

pub(super) async fn record(
    runtime: Arc<HarnessHostRuntime>,
    epoch: Arc<HarnessHostBridge>,
    user_id: String,
    conversation_id: String,
    ready: SessionReadyResult,
) -> Result<SessionReadyResult, ServiceError> {
    // The current Host epoch already owns this exact attachment.
    // Rebinding here would overwrite an in-flight conversation state and queue
    // reconciliation against a turn the live Host is already streaming.
    if ready.reused {
        if let Some(state) = ConversationState::recoverable_from_live_phase(ready.binding.phase) {
            let repair_store = runtime.store.clone();
            let repair_user_id = user_id.clone();
            let repair_conversation_id = conversation_id.clone();
            // A successful live response remains usable if the best-effort
            // repair cannot reach SQLite. Returning an error here would
            // recreate the false recovery surface this branch prevents.
            let _ = run_ledger(move || {
                repair_store.repair_failed_conversation_state(
                    &repair_user_id,
                    &repair_conversation_id,
                    state,
                    chrono::Utc::now().timestamp(),
                )
            })
            .await;
        }
        epoch.remember_durable_ready(&ready);
        return Ok(ready);
    }

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id.clone();
    let bind_conversation_id = conversation_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let native_session_id = ready.binding.native_session_id.clone();
    let binding_generation = ready.binding.binding_generation;
    let terminal_assistant_contract = ready.capabilities.terminal_assistant_contract.to_string();
    let native_reconciliation = ready.capabilities.native_reconciliation.to_string();
    run_ledger(move || {
        bind_store.bind_native_session(BindNativeSession {
            user_id: &bind_user_id,
            conversation_id: &bind_conversation_id,
            native_session_id: native_session_id.as_deref(),
            selected_model_id: selected_model_id.as_deref(),
            adapter_version: Some(&adapter_version),
            binding_generation,
            terminal_assistant_contract: &terminal_assistant_contract,
            native_reconciliation: &native_reconciliation,
            now: chrono::Utc::now().timestamp(),
        })
    })
    .await?;
    epoch.remember_durable_ready(&ready);

    // The bind above moved this conversation from `creating` to `ready` in
    // SQLite, and nothing else will tell an open view about it. A conversation
    // that was resumed rather than created has no first turn, no streamed
    // event, and therefore no other reason to refresh - so without this it
    // renders its opening state forever.
    //
    // Announced here, at the boundary that owns the transition, rather than in
    // the one caller that happened to notice: every resume path has the same
    // gap. A view that is not open ignores it.
    crate::event_sink::emit(
        runtime.events.as_ref(),
        EventScope::Everyone,
        HARNESS_RESYNCHRONISE,
        conversation_id.clone(),
    );

    schedule_native_reconciliation(runtime.clone(), user_id, conversation_id);
    Ok(ready)
}
