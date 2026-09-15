use rusqlite::params;

use super::types::{HarnessDisplayLabel, AGENT_LABEL_KEY};
use crate::store::ledger::LedgerError;
use crate::store::Store;

impl Store {
    pub fn known_harness_models(
        &self,
        user_id: &str,
        harness_id: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT model_id, display_name FROM harness_display_labels \
                 WHERE user_id = ?1 AND harness_id = ?2 AND model_id <> '' \
                 ORDER BY updated_at DESC",
            )
            .map_err(crate::store::db_error)?;
        let rows = statement
            .query_map(params![user_id, harness_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(crate::store::db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(crate::store::db_error)?;
        Ok(rows)
    }

    pub fn record_harness_display_labels(
        &self,
        user_id: &str,
        labels: &[HarnessDisplayLabel<'_>],
        now: i64,
    ) -> Result<(), LedgerError> {
        if labels.is_empty() {
            return Ok(());
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction()?;
        {
            let mut statement = transaction.prepare_cached(
                "INSERT INTO harness_display_labels( \
                   user_id, harness_id, model_id, display_name, updated_at \
                 ) VALUES(?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(user_id, harness_id, model_id) DO UPDATE SET \
                   display_name = excluded.display_name, \
                   updated_at = excluded.updated_at \
                 WHERE harness_display_labels.display_name <> excluded.display_name",
            )?;
            for label in labels {
                if label.harness_id.is_empty() || label.display_name.is_empty() {
                    continue;
                }
                statement.execute(params![
                    user_id,
                    label.harness_id,
                    label.model_id.unwrap_or(AGENT_LABEL_KEY),
                    label.display_name,
                    now,
                ])?;
            }
        }
        transaction.commit()?;
        Ok(())
    }
}
