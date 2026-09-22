use rusqlite::params;

use super::super::super::{db_error, Store};
use super::super::types::WorkerLiveness;

/// A bounded observation from a daemon-owned `status.json` mirror.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkerStatusMirror<'a> {
    pub state: WorkerLiveness,
    pub headline: &'a str,
    pub observed_at_ms: i64,
}

impl Store {
    /// Mirror a status file only when it still belongs to this live attempt.
    ///
    /// The file never selects a row or changes lifecycle state.  SQLite stays
    /// authoritative; this supplies the freshest bounded headline to views.
    pub fn mirror_file_worker_status(
        &self,
        run_id: &str,
        worker_id: &str,
        generation: i64,
        status: WorkerStatusMirror<'_>,
    ) -> Result<bool, String> {
        let headline = status.headline.trim();
        if headline.is_empty() || headline.chars().count() > 240 || generation < 1 {
            return Err("The worker status is invalid.".to_string());
        }
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_workers AS worker
                 SET status_state=?4,status_headline=?5,status_updated_at_ms=?6,
                     updated_at_ms=MAX(updated_at_ms,?6)
                 WHERE worker.id=?2 AND worker.run_id=?1
                   AND worker.current_generation=?3
                   AND EXISTS(
                     SELECT 1 FROM orchestration_worker_attempts AS attempt
                     WHERE attempt.worker_id=worker.id AND attempt.generation=?3
                       AND attempt.state IN ('admitting','running')
                   )",
                params![
                    run_id,
                    worker_id,
                    generation,
                    status.state.as_str(),
                    headline,
                    status.observed_at_ms,
                ],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }
}
