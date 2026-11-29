//! Account-owned claimed jobs are filtered before the bounded page.
use super::super::runs::{row_to_run, RUN_COLUMNS};
use super::super::{db_error, Store};
use super::run_job_types::parse_run_isolation;
use super::ClaimedRunJob;
use rusqlite::params;

impl Store {
    pub fn claimed_run_jobs_for_user(
        &self,
        user_id: &str,
        worker_id: &str,
        limit: i64,
    ) -> Result<Vec<ClaimedRunJob>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS},job.fence,job.attempt,run.isolation_mode,run.sandbox_profile
             FROM run_jobs AS job JOIN runs AS run ON run.id=job.run_id
             WHERE run.user_id=?1 AND job.state='claimed'
               AND job.claimed_by=?2 AND run.phase='preparing'
             ORDER BY run.created_at_ms,run.id LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, worker_id, limit.clamp(1, 50)], |row| {
                let run = row_to_run(row, 0)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
                let width = row.as_ref().column_count();
                let (isolation_mode, sandbox_profile) =
                    parse_run_isolation(row.get(width - 2)?, row.get(width - 1)?)?;
                Ok(ClaimedRunJob {
                    objective: run.brief_snapshot.clone(),
                    report_timestamp_ms: run.report_timestamp_ms,
                    isolation_mode,
                    sandbox_profile,
                    run,
                    fence: row.get(width - 4)?,
                    attempt: row.get(width - 3)?,
                    worker_id: worker_id.into(),
                })
            })
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
