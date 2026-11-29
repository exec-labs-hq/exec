//! Durable conversation binding and turn ledger helpers for sandboxed Runs.

use std::sync::Arc;

use exec_domain::sessions::effects::SpawnRequest;
use exec_domain::store::ledger::{
    AppendItem, BeginUserTurn, BindNativeSession, ContentOrigin, ConversationState, ItemKind,
    ItemMutation, ItemSource, LedgerError, NewConversationBinding, NewTurn, TurnSettlement,
    TurnTerminalState, MAX_TEXT_BYTES,
};
use exec_domain::store::Store;

use super::preflight::SandboxError;
use super::prompts::SandboxPrompt;
use super::turn_process::{CapturedOutput, ProcessOutcome};

pub(crate) const ADAPTER: &str = "sandbox-podman-v1";

pub(super) fn create_and_issue_capability(
    store: &Store,
    request: &SpawnRequest,
    now_sec: i64,
    now_ms: i64,
) -> Result<String, SandboxError> {
    let binding = store
        .conversation_binding(&request.user_id, &request.conversation_id)
        .map_err(ledger_failure)?;
    match binding {
        Some(binding)
            if binding.thread_id == request.thread_id
                && binding.harness_id == request.harness_id
                && binding.adapter_version.as_deref() == Some(ADAPTER) => {}
        Some(_) => {
            return Err(SandboxError::Execution(
                "Sandbox conversation binding is invalid.".into(),
            ))
        }
        None => store
            .create_conversation_binding(NewConversationBinding {
                id: &request.conversation_id,
                thread_id: &request.thread_id,
                user_id: &request.user_id,
                title: &request.title,
                title_source: "generated",
                harness_id: &request.harness_id,
                selected_model_id: request.model_id.as_deref(),
                adapter_version: Some(ADAPTER),
                transcript_protocol: "v2",
                now: now_sec,
            })
            .map_err(ledger_failure)?,
    }
    store
        .issue_conversation_capability(
            &request.user_id,
            &request.thread_id,
            &request.conversation_id,
            &request.capability,
            now_ms,
        )
        .map_err(|_| {
            SandboxError::Execution("Sandbox conversation access could not be saved.".into())
        })
}

pub(super) fn bind_container_session(
    store: &Store,
    request: &SpawnRequest,
    container_id: &str,
    now_sec: i64,
) -> Result<(), SandboxError> {
    store
        .bind_native_session(BindNativeSession {
            user_id: &request.user_id,
            conversation_id: &request.conversation_id,
            native_session_id: Some(container_id),
            selected_model_id: request.model_id.as_deref(),
            adapter_version: Some(ADAPTER),
            binding_generation: 1,
            terminal_assistant_contract: "optional",
            native_reconciliation: "none",
            now: now_sec,
        })
        .map_err(ledger_failure)
}

fn ledger_failure(error: LedgerError) -> SandboxError {
    tracing::warn!(target: "sandbox", code = "sandbox_ledger_write_failed", reason = error.diagnostic_reason(), "Could not write sandbox conversation");
    SandboxError::Execution("Sandbox conversation history could not be saved.".into())
}

pub(super) fn record_prompt_turn(
    store: &Store,
    user_id: &str,
    conversation_id: &str,
    harness_id: &str,
    model_id: Option<&str>,
    prompt: SandboxPrompt<'_>,
    now_sec: i64,
) -> Result<String, SandboxError> {
    let (origin, rights) = match prompt {
        SandboxPrompt::Human(_) => (ContentOrigin::HumanProvided, "user_authored"),
        SandboxPrompt::WorkerBrief(_) => (ContentOrigin::SystemGenerated, "exec_generated"),
    };
    let id = uuid::Uuid::new_v4();
    let item_id = format!("sbx-user-{id}");
    let turn_id = format!("sbx-turn-{id}");
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: &item_id,
                conversation_id,
                user_id,
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: Some(&item_id),
                turn_id: None,
                parent_item_id: None,
                content_origin: origin,
                rights_basis: rights,
                text_content: Some(prompt.text()),
                payload_json: None,
                now: now_sec,
            },
            turn: NewTurn {
                id: &turn_id,
                conversation_id,
                user_item_id: &item_id,
                native_turn_id: Some(&turn_id),
                harness_id,
                model_id,
                adapter_version: Some(ADAPTER),
                now: now_sec,
            },
        })
        .map_err(ledger_failure)?;
    Ok(turn_id)
}

pub(super) struct TurnLedger {
    pub store: Arc<Store>,
    pub user_id: String,
    pub conversation_id: String,
    pub turn_id: String,
    pub(super) events: Option<Arc<super::SandboxEvents>>,
}

impl TurnLedger {
    pub(super) fn mark_working(&self) -> Result<(), SandboxError> {
        self.store
            .set_conversation_state(
                &self.user_id,
                &self.conversation_id,
                ConversationState::Working,
                chrono::Utc::now().timestamp(),
            )
            .map_err(|error| {
                self.finish(ProcessOutcome::LaunchFailed, CapturedOutput::default());
                ledger_failure(error)
            })
    }

    pub(super) fn finish(&self, result: ProcessOutcome, captured: CapturedOutput) -> bool {
        let now = chrono::Utc::now().timestamp();
        let mut persisted = true;
        let text = String::from_utf8_lossy(&captured.bytes);
        let (mut terminal, mut reason) =
            turn_outcome(result, captured.truncated || text.len() > MAX_TEXT_BYTES);
        let mut end = text.len().min(MAX_TEXT_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let text = &text[..end];
        if !text.trim().is_empty() && self.record_output(text, terminal, now).is_err() {
            terminal = TurnTerminalState::Failed;
            reason = Some("Sandbox agent output could not be saved.");
        }
        if let Some(reason) = reason {
            if let Err(error) = self.record_fault(reason, now) {
                persisted = false;
                let _ = ledger_failure(error);
            }
        }
        let terminal_source = format!("sbx-exit-{}", self.turn_id);
        if let Err(error) = self.store.settle_turn(TurnSettlement {
            turn_id: &self.turn_id,
            terminal_source_key: &terminal_source,
            terminal_state: terminal,
            now,
        }) {
            let _ = ledger_failure(error);
            return false;
        }
        let state = if terminal == TurnTerminalState::Failed {
            ConversationState::Failed
        } else {
            ConversationState::Idle
        };
        if let Err(error) =
            self.store
                .set_conversation_state(&self.user_id, &self.conversation_id, state, now)
        {
            let _ = ledger_failure(error);
            return false;
        }
        self.emit_turn_end(terminal);
        persisted
    }

    fn record_output(
        &self,
        text: &str,
        terminal: TurnTerminalState,
        now: i64,
    ) -> Result<(), LedgerError> {
        let item_id = super::live_events::assistant_item_id(&self.turn_id);
        let payload = serde_json::json!({ "itemId": item_id }).to_string();
        self.store
            .upsert_current_item(ItemMutation {
                id: &item_id,
                conversation_id: &self.conversation_id,
                user_id: &self.user_id,
                canonical_key: &item_id,
                turn_id: Some(&self.turn_id),
                parent_item_id: None,
                source: ItemSource::Harness,
                kind: ItemKind::AssistantMessage,
                semantic_type: "assistant_message",
                revision: 1,
                normalized_status: Some(terminal.as_str()),
                native_status: None,
                content_origin: ContentOrigin::HarnessGenerated,
                rights_basis: "harness_output",
                text_content: Some(text),
                payload_json: Some(&payload),
                recovered: false,
                post_settlement: false,
                now,
            })
            .map(|_| ())
    }

    fn record_fault(&self, text: &str, now: i64) -> Result<(), LedgerError> {
        let item_id = format!("sbx-error-{}", self.turn_id);
        self.store
            .append_item(AppendItem {
                id: &item_id,
                conversation_id: &self.conversation_id,
                user_id: &self.user_id,
                source: ItemSource::Host,
                kind: ItemKind::Error,
                native_event_id: Some(&item_id),
                turn_id: Some(&self.turn_id),
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "owner",
                text_content: Some(text),
                payload_json: None,
                now,
            })
            .map(|_| ())
    }
}

fn turn_outcome(
    result: ProcessOutcome,
    truncated: bool,
) -> (TurnTerminalState, Option<&'static str>) {
    let reason = match result {
        ProcessOutcome::Exited(status) if status.success() && !truncated => {
            return (TurnTerminalState::Completed, None);
        }
        ProcessOutcome::Exited(status) if status.success() => "Sandbox agent output exceeded the conversation limit.",
        ProcessOutcome::Exited(status) if matches!(status.code(), Some(126 | 127)) => {
            "The sandbox agent could not start. Check that its executable is installed in the sandbox image."
        }
        ProcessOutcome::Exited(_) => "The sandbox agent exited unsuccessfully.",
        ProcessOutcome::LaunchFailed => "The sandbox agent process could not start.",
        ProcessOutcome::OutputFailed => "Sandbox agent output could not be read.",
        ProcessOutcome::TimedOut => "The sandbox agent reached the Run time limit.",
        ProcessOutcome::Cancelled => return (TurnTerminalState::Cancelled, None),
    };
    (TurnTerminalState::Failed, Some(reason))
}

#[cfg(test)]
#[path = "ledger_tests.rs"]
mod tests;
