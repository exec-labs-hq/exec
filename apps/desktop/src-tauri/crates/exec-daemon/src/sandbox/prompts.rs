//! Shared supervised prompt admission for owned sandbox conversations.

use super::ledger;
use super::preflight::SandboxError;
use super::turn_process;
use super::SandboxManager;

#[derive(Clone, Copy)]
pub(super) enum SandboxPrompt<'a> {
    Human(&'a str),
    WorkerBrief(&'a str),
}

impl<'a> SandboxPrompt<'a> {
    pub(super) fn text(self) -> &'a str {
        match self {
            Self::Human(text) | Self::WorkerBrief(text) => text,
        }
    }

    pub(super) fn is_worker(self) -> bool {
        matches!(self, Self::WorkerBrief(_))
    }
}

impl SandboxManager {
    pub fn send_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
    ) -> Result<(), SandboxError> {
        self.send_scoped_prompt(user_id, conversation_id, SandboxPrompt::Human(text), effort)
    }

    pub fn deliver_worker_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
    ) -> Result<(), SandboxError> {
        self.send_scoped_prompt(
            user_id,
            conversation_id,
            SandboxPrompt::WorkerBrief(text),
            effort,
        )
    }

    fn send_scoped_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        prompt: SandboxPrompt<'_>,
        effort: Option<&str>,
    ) -> Result<(), SandboxError> {
        let lease = self.runner_launch_lease(user_id)?;
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        self.validate_runner_launch(lease.as_ref())?;
        let entry = guard
            .get_mut(conversation_id)
            .filter(|entry| entry.user_id == user_id && (!prompt.is_worker() || entry.is_worker))
            .ok_or_else(|| SandboxError::Execution("Sandbox session was not found.".into()))?;
        if entry
            .turn
            .as_ref()
            .is_some_and(turn_process::SandboxTurn::is_running)
        {
            return Err(SandboxError::Execution(
                "The sandbox agent is already working.".into(),
            ));
        }
        if let Some(previous) = entry.turn.take() {
            if !self.runtime.block_on(previous.join()) {
                return Err(SandboxError::Execution(
                    "The previous sandbox turn could not be saved.".into(),
                ));
            }
        }
        let turn_id = ledger::record_prompt_turn(
            &self.store,
            user_id,
            conversation_id,
            &entry.harness_id,
            entry.model_id.as_deref(),
            prompt,
            chrono::Utc::now().timestamp(),
        )?;
        let ledger = ledger::TurnLedger {
            store: self.store.clone(),
            user_id: user_id.to_owned(),
            conversation_id: conversation_id.to_owned(),
            turn_id,
            events: self.events.clone(),
        };
        let command = entry.container.exec_command(
            &entry.harness_id,
            entry.model_id.as_deref(),
            effort,
            Some(&entry.mcp_token),
            prompt.text(),
        );
        entry.turn = Some(turn_process::SandboxTurn::start(
            &self.runtime,
            command,
            ledger,
            entry.deadline_at_ms,
        )?);
        if let Err(error) = self.validate_runner_launch(lease.as_ref()) {
            if let Some(turn) = &entry.turn {
                turn.request_stop();
            }
            return Err(error);
        }
        Ok(())
    }
}
