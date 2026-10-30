use super::send::{send_with_source, SendReceipt};
use crate::orchestration::message::ResultSource;
use crate::orchestration::outgoing::Outgoing;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::db_error;

impl crate::store::Store {
    /// Send in its own write transaction: stored together or not at all.
    pub fn orchestration_send(
        &self,
        conversation_id: &str,
        outgoing: &Outgoing,
        result_commit_sha: Option<&str>,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        self.orchestration_send_with_source(
            conversation_id,
            outgoing,
            result_commit_sha,
            ResultSource::Reported,
            now_ms,
        )
    }

    pub(crate) fn orchestration_send_with_source(
        &self,
        conversation_id: &str,
        outgoing: &Outgoing,
        result_commit_sha: Option<&str>,
        source: ResultSource,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let receipt = send_with_source(
            &transaction,
            conversation_id,
            outgoing,
            result_commit_sha,
            source,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(receipt)
    }
}
