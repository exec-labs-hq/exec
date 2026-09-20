use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::board::{read_goal, RUN_COLUMNS};
use super::runs::row_to_run;
use super::{
    enqueue_goal_projection_in_transaction, enqueue_run_projection_in_transaction,
    GoalRunAdmission, GoalRunSkipReason, RunRecord,
};

const MAX_REQUEST_ID_BYTES: usize = 128;

fn read_run_for_key(
    transaction: &Transaction<'_>,
    user_id: &str,
    activation_key: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {RUN_COLUMNS} FROM runs AS run
                 WHERE run.activation_key=?1 AND run.user_id=?2"
            ),
            params![activation_key, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

fn active_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    goal_id: &str,
) -> Result<Option<(RunRecord, GoalRunSkipReason)>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {RUN_COLUMNS},job.state FROM runs AS run
                 LEFT JOIN run_jobs AS job ON job.run_id=run.id
                 WHERE run.goal_id=?1 AND run.user_id=?2 AND run.phase<>'settled'
                 ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1"
            ),
            params![goal_id, user_id],
            |row| {
                let run = row_to_run(row, 0)?.expect("selected Run exists");
                let state: Option<String> = row.get(23)?;
                let reason = match state.as_deref() {
                    Some("queued") => GoalRunSkipReason::RunAlreadyQueued,
                    Some(_) | None => GoalRunSkipReason::RunStillActive,
                };
                Ok((run, reason))
            },
        )
        .optional()
        .map_err(db_error)
}

fn active_thread_id(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
) -> Result<Option<String>, String> {
    transaction
        .query_row(
            "SELECT thread.id FROM threads AS thread
             JOIN repositories AS repository
               ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
              AND repository.deleted_at IS NULL
             WHERE thread.user_id=?1 AND thread.repository_id=?2 AND thread.kind='repository'
               AND thread.state='active' AND thread.deleted_at IS NULL
             ORDER BY thread.last_active DESC,thread.id ASC LIMIT 1",
            params![user_id, repository_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    /// Admit one manual Goal Run without creating a repository thread on its behalf.
    pub fn admit_manual_goal_run(
        &self,
        user_id: &str,
        goal_id: &str,
        request_id: &str,
        max_run_seconds: i64,
        now_ms: i64,
    ) -> Result<GoalRunAdmission, String> {
        if request_id.is_empty()
            || request_id.len() > MAX_REQUEST_ID_BYTES
            || !(60..=2_592_000).contains(&max_run_seconds)
        {
            return Err("Run input is not valid.".to_string());
        }
        let activation_key = format!("manual:{user_id}:{request_id}");
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(run) = read_run_for_key(&transaction, user_id, &activation_key)? {
            transaction.commit().map_err(db_error)?;
            return Ok(GoalRunAdmission::Existing(run));
        }
        let goal = read_goal(&transaction, user_id, goal_id)?
            .filter(|goal| goal.archived_at_ms.is_none())
            .ok_or_else(|| "Goal is unavailable.".to_string())?;
        if let Some((run, _reason)) = active_run(&transaction, user_id, goal_id)? {
            transaction.commit().map_err(db_error)?;
            return Ok(GoalRunAdmission::Existing(run));
        }
        let Some(thread_id) = active_thread_id(&transaction, user_id, &goal.repository_id)? else {
            transaction.commit().map_err(db_error)?;
            return Ok(GoalRunAdmission::Skipped(
                GoalRunSkipReason::NoActiveRepositoryThread,
            ));
        };
        let attempt_no: i64 = transaction
            .query_row(
                "SELECT COALESCE(MAX(attempt_no),0)+1 FROM runs WHERE goal_id=?1",
                [&goal.id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let run_id = format!("run_{}", uuid::Uuid::new_v4());
        transaction
            .execute(
                "INSERT INTO runs(
                   id,goal_id,goal_version,user_id,organization_id,repository_id,attempt_no,trigger,
                   activation_key,thread_id,parent_conversation_id,phase,brief_snapshot,
                   max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,'manual',?8,?9,NULL,'planning',?10,?11,?12,?12,?12)",
                params![
                    &run_id,
                    &goal.id,
                    goal.version,
                    user_id,
                    &goal.organization_id,
                    &goal.repository_id,
                    attempt_no,
                    &activation_key,
                    &thread_id,
                    &goal.objective,
                    max_run_seconds,
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO run_jobs(run_id,state,attempt,fence,not_before_ms,created_at_ms,updated_at_ms)
                 VALUES(?1,'queued',0,0,?2,?2,?2)",
                params![&run_id, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run_for_key(&transaction, user_id, &activation_key)?
            .ok_or_else(|| "Run was not persisted.".to_string())?;
        enqueue_goal_projection_in_transaction(&transaction, &goal, now_ms)?;
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(GoalRunAdmission::Admitted(run))
    }
}
