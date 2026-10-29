use super::*;
use crate::orchestration::message::{Outcome, ResultSource};
use crate::orchestration::report::capped;
impl OrchestrationService {
    pub fn send_fallback(
        &self,
        conversation_id: &str,
        text: &str,
        key: &str,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        let outgoing = Outgoing {
            to: "parent".into(),
            kind: MessageKind::Result,
            // However long the agent's last message was, the result Exec records for it is kept.
            text: capped(text),
            re: None,
            interrupt: false,
            artifacts: vec![],
            outcome: Some(Outcome::Ok),
            metrics: None,
            key: key.into(),
        };
        self.send_with_source(
            conversation_id,
            &outgoing,
            None,
            ResultSource::Fallback,
            now_ms,
        )
    }
    pub(super) fn send_with_source(
        &self,
        conversation_id: &str,
        outgoing: &Outgoing,
        result_commit_sha: Option<&str>,
        source: ResultSource,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        let snapshot = match (outgoing.kind, result_commit_sha) {
            (MessageKind::Result, None) => self.snapshot_for(conversation_id)?,
            (_, given) => given.map(str::to_string),
        };
        let receipt = self.store.orchestration_send_with_source(
            conversation_id,
            outgoing,
            snapshot.as_deref(),
            source,
            now_ms,
        )?;
        self.notifier.notify(&receipt.recipients());
        if let Some(first) = receipt.delivered.iter().find(|d| !d.replayed) {
            self.ports.runtime.notify_message(&first.message.run_id);
        }
        self.ports.runtime.wake_engine();
        Ok(receipt)
    }
}
