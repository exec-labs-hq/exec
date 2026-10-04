use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

#[derive(Debug, Clone)]
pub struct RunOpenLocation {
    pub run_id: String,
    pub thread_id: Option<String>,
    pub report_available: bool,
}

#[derive(Debug, Clone)]
pub struct RunReportSources {
    pub worktree_path: Option<String>,
    pub repository_path: Option<String>,
    pub relative_path: String,
    pub commit_sha: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct RunQueueDepths {
    pub waiting: i64,
    pub executing: i64,
    pub oldest_waiting_at_ms: Option<i64>,
}

impl Store {
    pub fn run_open_location(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<RunOpenLocation>, String> {
        let Some(run) = self.run(user_id, run_id)? else {
            return Ok(None);
        };
        let thread_id = self
            .active_repository_thread(user_id, &run.thread_id)?
            .filter(|thread| thread.repository_id.as_deref() == Some(run.repository_id.as_str()))
            .map(|thread| thread.id);
        let report_available: bool = self
            .lock_connection()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM run_reports WHERE run_id=?1)",
                [run_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(Some(RunOpenLocation {
            run_id: run.id,
            thread_id,
            report_available,
        }))
    }

    pub fn run_report_sources(
        &self,
        user_id: &str,
        organization_id: &str,
        repository_id: &str,
        goal_id: &str,
        run_id: &str,
    ) -> Result<Option<RunReportSources>, String> {
        let connection = self.lock_connection()?;
        let source = connection
            .query_row(
                "SELECT repository.path,
                        CASE WHEN thread.deleted_at IS NULL AND thread.state='active'
                             THEN thread.worktree_path END,
                        goal.slug,report.relative_path,report.commit_sha
                 FROM runs AS run
                 JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN repositories AS repository
                   ON repository.id=run.repository_id AND repository.user_id=run.user_id
                  AND repository.deleted_at IS NULL
                 LEFT JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                 LEFT JOIN run_reports AS report ON report.run_id=run.id
                 WHERE run.id=?1 AND run.user_id=?2 AND run.goal_id=?3
                   AND run.repository_id=?4 AND run.organization_id=?5",
                params![run_id, user_id, goal_id, repository_id, organization_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        let Some((repository_path, worktree_path, slug, stored_path, commit_sha)) = source else {
            return Ok(None);
        };
        let relative_path =
            stored_path.unwrap_or_else(|| crate::exec::goal::report::relative_path(&slug, run_id));
        let commit_sha = commit_sha.filter(|sha| {
            sha.len() == 40 && sha.chars().all(|character| character.is_ascii_hexdigit())
        });
        Ok(Some(RunReportSources {
            worktree_path,
            repository_path: Some(repository_path),
            relative_path,
            commit_sha,
        }))
    }

    pub fn goal_run_max_seconds(
        &self,
        user_id: &str,
        goal_id: &str,
    ) -> Result<Option<i64>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COALESCE(
                   goal.schedule_max_run_seconds,
                   (SELECT run.max_run_seconds FROM runs AS run
                    WHERE run.goal_id=goal.id ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1)
                 ) FROM goals AS goal
                 WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL",
                params![goal_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
            .map(|value| value.flatten())
    }

    pub fn run_queue_depths(&self, user_id: &str) -> Result<RunQueueDepths, String> {
        self.lock_connection()?
            .query_row(
                "SELECT
                   COALESCE(SUM(job.state='queued' AND run.phase='planning'),0),
                   COALESCE(SUM(job.state='claimed'),0),
                   MIN(CASE WHEN job.state='queued' AND run.phase='planning'
                            THEN run.created_at_ms END)
                 FROM run_jobs AS job JOIN runs AS run ON run.id=job.run_id
                 JOIN goals AS goal ON goal.id=run.goal_id
                 WHERE run.user_id=?1 AND goal.archived_at_ms IS NULL",
                [user_id],
                |row| {
                    Ok(RunQueueDepths {
                        waiting: row.get(0)?,
                        executing: row.get(1)?,
                        oldest_waiting_at_ms: row.get(2)?,
                    })
                },
            )
            .map_err(db_error)
    }
}
