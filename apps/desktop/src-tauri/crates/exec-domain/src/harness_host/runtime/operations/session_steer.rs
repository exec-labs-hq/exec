//! `harness_session_steer`: the person adds an idea to work that is already running.
//!
//! The agent keeps its turn. The text goes to the Harness Host's `session.inject`, which only a harness
//! that can steer an active turn in place (`midTurnInput: steer`) is asked to take here; boundary-only
//! harnesses start a second native turn whose output would outlive the durable turn it was attached to.
//! Nothing is interrupted and nothing is restarted, so a refusal costs the running work nothing.

use super::super::*;
use crate::harness_host::protocol::{SessionInjectFailReason, SessionInjectRequest};

/// What became of an idea offered to a running turn.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct SteerResult {
    pub delivered: bool,
    /// Why it was not delivered: `no_active_turn` or `unsupported` (the harness cannot take input mid-turn).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}

impl SteerResult {
    fn delivered() -> Self {
        Self {
            delivered: true,
            reason: None,
        }
    }

    fn refused(reason: &'static str) -> Self {
        Self {
            delivered: false,
            reason: Some(reason),
        }
    }
}

fn supports_mid_turn_steer(harness_id: &str) -> bool {
    matches!(harness_id, "codex" | "pi")
}

/// Offer `text` to the turn `conversation_id` is running. The newest open turn is named in the request, so
/// an idea meant for one turn can never land in the next.
pub async fn harness_session_steer(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    text: String,
) -> Result<SteerResult, ServiceError> {
    let text = text.trim().to_owned();
    if text.is_empty() || text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "invalid_steer",
            "Say the idea in a sentence or two.",
            false,
        ));
    }
    let runtime = runtime.clone();
    require_writable_transcript(&runtime)?;
    let (binding, _admission) =
        active_binding_with_admission(&runtime, &user_id, &conversation_id).await?;
    if !supports_mid_turn_steer(&binding.harness_id) {
        return Ok(SteerResult::refused("unsupported"));
    }

    let store = runtime.store.clone();
    let open_conversation_id = conversation_id.clone();
    let Some(turn_id) =
        run_ledger(move || store.latest_open_turn_id(&open_conversation_id)).await?
    else {
        return Ok(SteerResult::refused("no_active_turn"));
    };

    let response = match runtime
        .clone()
        .request(
            user_id.clone(),
            HarnessRequest::SessionInjectRequest(SessionInjectRequest {
                op: "session.inject".into(),
                session_id: binding.id,
                message_id: None,
                text: text.clone(),
                expected_turn_id: Some(turn_id.clone()),
                interrupt: Some(false),
            }),
        )
        .await
    {
        Ok(response) => response,
        Err(error) if error.code == "unknown_session" => {
            return Ok(SteerResult::refused("no_active_turn"));
        }
        Err(error) => return Err(error),
    };
    let HarnessResponse::SessionInjectedResult(result) = response else {
        return Err(unexpected_response());
    };
    if !(result.injected || result.delivered == Some(true)) {
        return Ok(SteerResult::refused(match result.reason {
            Some(SessionInjectFailReason::NoActiveTurn | SessionInjectFailReason::TurnMismatch) => {
                "no_active_turn"
            }
            _ => "unsupported",
        }));
    }
    record_steer(&runtime, user_id, conversation_id, turn_id, text).await;
    Ok(SteerResult::delivered())
}

/// Keep what the agent was told in the conversation, beside the turn it joined. The agent already has the
/// text, so a ledger failure here must not turn a delivered idea into a reported failure.
async fn record_steer(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
    turn_id: String,
    text: String,
) {
    let store = runtime.store.clone();
    let commit_health = runtime.commit_health.clone();
    let write_conversation_id = conversation_id.clone();
    let write_turn_id = turn_id.clone();
    let recorded = run_ledger(move || {
        let commit = commit_health.begin();
        let result = store
            .append_item(AppendItem {
                id: &Uuid::new_v4().to_string(),
                conversation_id: &write_conversation_id,
                user_id: &user_id,
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: Some(&write_turn_id),
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(&text),
                payload_json: None,
                now: chrono::Utc::now().timestamp(),
            })
            .map(|_| ());
        commit.complete();
        result
    })
    .await;
    match recorded {
        Ok(()) => {
            runtime.diagnostics.committed();
            crate::event_sink::emit(
                runtime.events.as_ref(),
                EventScope::Everyone,
                HARNESS_RESYNCHRONISE,
                conversation_id,
            );
        }
        Err(_) => {
            runtime.diagnostics.persistence_failed();
            emit_persistence_failure(
                runtime.events.as_ref(),
                &conversation_id,
                Some(turn_id),
                "steer_persistence",
                "turn",
            );
        }
    }
}
