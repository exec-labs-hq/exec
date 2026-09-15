use rusqlite::params;

use super::super::{db_error, Store};
use super::{CollectionIngestionClient, PendingCollectionUpload};

const RETRY_BACKOFF_SECONDS: i64 = 60;

impl Store {
    pub fn pending_collection_uploads(
        &self,
        now: i64,
        limit: i64,
    ) -> Result<Vec<PendingCollectionUpload>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,payload_sha256,payload_json FROM cloud_collection_outbox \
                 WHERE delivered_at IS NULL AND next_attempt_at <= ?1 \
                 ORDER BY created_at,id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![now, limit.clamp(1, 100)], |row| {
                let payload_json: String = row.get(2)?;
                let envelope = serde_json::from_str(&payload_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        payload_json.len(),
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?;
                Ok(PendingCollectionUpload {
                    outbox_id: row.get(0)?,
                    payload_sha256: row.get(1)?,
                    envelope,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    /// Drain due outbox rows through an authenticated transport implementation.
    /// Failed attempts remain local and retryable; the transport error is never
    /// persisted verbatim because it can contain sensitive server detail.
    pub fn drain_collection_outbox<C: CollectionIngestionClient>(
        &self,
        client: &C,
        now: i64,
        limit: i64,
    ) -> Result<u64, String> {
        let pending = self.pending_collection_uploads(now, limit)?;
        let mut delivered = 0;
        for upload in pending {
            match client.submit(&upload) {
                Ok(receipt_id) => {
                    delivered +=
                        self.mark_collection_delivered(&upload.outbox_id, &receipt_id, now)?;
                }
                Err(_) => self.record_collection_failure(&upload.outbox_id, now)?,
            }
        }
        Ok(delivered)
    }

    fn mark_collection_delivered(
        &self,
        outbox_id: &str,
        receipt_id: &str,
        now: i64,
    ) -> Result<u64, String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE cloud_collection_outbox SET receipt_id=?1,delivered_at=?2,last_error=NULL \
                 WHERE id=?3 AND delivered_at IS NULL",
                params![receipt_id, now, outbox_id],
            )
            .map(|changed| changed as u64)
            .map_err(db_error)
    }

    fn record_collection_failure(&self, outbox_id: &str, now: i64) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute(
                "UPDATE cloud_collection_outbox \
                 SET attempt_count=attempt_count+1,next_attempt_at=?1,last_error='temporarily unavailable' \
                 WHERE id=?2 AND delivered_at IS NULL",
                params![now.saturating_add(RETRY_BACKOFF_SECONDS), outbox_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
