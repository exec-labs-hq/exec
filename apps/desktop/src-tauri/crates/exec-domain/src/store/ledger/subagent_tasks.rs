//! Durable projection for canonical child-agent task lifecycle events.

use super::*;
use crate::harness_host::protocol::{
    HarnessRuntimeEvent, HarnessRuntimeEventPayloadTaskStatus, HarnessRuntimeEventType,
};
use serde::Serialize;

/// The durable projection and the renderer snapshot share this capacity.
/// Admission never evicts working, waiting, or idle tasks. At capacity, the
/// oldest terminal projection is replaced; otherwise the new task is ignored.
const MAX_SUBAGENT_TASKS_PER_CONVERSATION: i64 = 64;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessSubagentTask {
    pub id: String,
    pub spawn_turn_id: String,
    pub label: String,
    pub role: Option<String>,
    pub status: String,
    pub started_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
}

impl Store {
    /// Atomically apply one canonical `task.*` transition without adding a
    /// legacy carrier row to the parent transcript.
    pub fn append_harness_subagent_task(
        &self,
        conversation_id: &str,
        runtime: &HarnessRuntimeEvent,
        now: i64,
    ) -> Result<bool, LedgerError> {
        let transition = TaskTransition::from_runtime(runtime)?;
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1 AND deleted_at IS NULL AND archived_at IS NULL)",
            [conversation_id],
            |row| row.get::<_, i64>(0).map(|value| value == 1),
        )?;
        if !exists {
            return Err(LedgerError::UnknownConversation);
        }
        exact_turn_id_in_transaction(
            &transaction,
            conversation_id,
            Some(transition.spawn_turn_id),
        )?;
        if turn_is_terminal(&transaction, transition.spawn_turn_id)? {
            transaction.commit()?;
            return Ok(false);
        }

        let existing: Option<(String, String)> = transaction
            .query_row(
                "SELECT spawn_turn_id,status FROM harness_subagent_tasks \
                 WHERE conversation_id=?1 AND task_id=?2",
                params![conversation_id, transition.task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((spawn_turn_id, status)) = existing.as_ref() {
            if spawn_turn_id != transition.spawn_turn_id {
                return Err(LedgerError::InvalidEvent(
                    "subagent task cannot move to another parent turn".into(),
                ));
            }
            if is_terminal(status) {
                transaction.commit()?;
                return Ok(false);
            }
        } else {
            if runtime.type_ != HarnessRuntimeEventType::TaskStarted {
                return Err(LedgerError::InvalidEvent(
                    "subagent task must begin with task.started".into(),
                ));
            }
            if !admit_new_task(&transaction, conversation_id)? {
                transaction.commit()?;
                return Ok(false);
            }
        }

        transaction.execute(
            "INSERT INTO harness_subagent_tasks( \
               conversation_id,task_id,spawn_turn_id,task_label,task_role,status,last_event_id, \
               started_at,updated_at,completed_at \
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8,?9) \
             ON CONFLICT(conversation_id,task_id) DO UPDATE SET \
               task_label=CASE WHEN excluded.task_label='' THEN harness_subagent_tasks.task_label ELSE excluded.task_label END, \
               task_role=COALESCE(excluded.task_role,harness_subagent_tasks.task_role), \
               status=excluded.status,last_event_id=excluded.last_event_id,updated_at=excluded.updated_at, \
               completed_at=COALESCE(excluded.completed_at,harness_subagent_tasks.completed_at)",
            params![
                conversation_id,
                transition.task_id,
                transition.spawn_turn_id,
                transition.label.unwrap_or(""),
                transition.role,
                transition.status,
                runtime.event_id,
                now,
                is_terminal(transition.status).then_some(now),
            ],
        )?;
        transaction.commit()?;
        Ok(true)
    }

    pub fn conversation_subagent_tasks(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Vec<HarnessSubagentTask>, LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        conversation_subagent_tasks_from_connection(&guard, user_id, conversation_id)
    }
}

/// Settle every unfinished child of one parent turn in the parent's transaction.
pub(crate) fn sweep_open_subagent_tasks_to_terminal(
    transaction: &Transaction<'_>,
    spawn_turn_id: &str,
    terminal_state: TurnTerminalState,
    now: i64,
) -> Result<(), LedgerError> {
    let status = match terminal_state {
        TurnTerminalState::Completed => "completed",
        TurnTerminalState::Failed => "failed",
        TurnTerminalState::Interrupted | TurnTerminalState::Cancelled => "interrupted",
    };
    transaction.execute(
        "UPDATE harness_subagent_tasks SET status=?1,updated_at=?2,completed_at=?2 \
         WHERE spawn_turn_id=?3 AND status IN ('working','waiting','idle')",
        params![status, now, spawn_turn_id],
    )?;
    Ok(())
}

/// Makes room for one newly discovered child without ever hiding a live one.
fn admit_new_task(
    transaction: &Transaction<'_>,
    conversation_id: &str,
) -> Result<bool, LedgerError> {
    let retained: i64 = transaction.query_row(
        "SELECT COUNT(*) FROM harness_subagent_tasks WHERE conversation_id=?1",
        [conversation_id],
        |row| row.get(0),
    )?;
    if retained < MAX_SUBAGENT_TASKS_PER_CONVERSATION {
        return Ok(true);
    }

    let evicted = transaction.execute(
        "DELETE FROM harness_subagent_tasks
         WHERE rowid=(
           SELECT rowid FROM harness_subagent_tasks
           WHERE conversation_id=?1
             AND status IN ('completed', 'failed', 'interrupted')
           ORDER BY completed_at ASC, updated_at ASC, task_id ASC
           LIMIT 1
         )",
        [conversation_id],
    )?;
    Ok(evicted == 1)
}

pub(crate) fn conversation_subagent_tasks_from_connection(
    connection: &Connection,
    user_id: &str,
    conversation_id: &str,
) -> Result<Vec<HarnessSubagentTask>, LedgerError> {
    let mut statement = connection.prepare(
        "SELECT task.task_id,task.spawn_turn_id,task.task_label,task.task_role,task.status, \
                task.started_at,task.updated_at,task.completed_at \
         FROM harness_subagent_tasks AS task \
         JOIN conversations AS conversation ON conversation.id=task.conversation_id \
         WHERE task.conversation_id=?1 AND conversation.user_id=?2 \
           AND conversation.deleted_at IS NULL \
         ORDER BY task.started_at ASC,task.task_id ASC LIMIT ?3",
    )?;
    let rows = statement.query_map(
        params![
            conversation_id,
            user_id,
            MAX_SUBAGENT_TASKS_PER_CONVERSATION
        ],
        |row| {
            Ok(HarnessSubagentTask {
                id: row.get(0)?,
                spawn_turn_id: row.get(1)?,
                label: row.get(2)?,
                role: row.get(3)?,
                status: row.get(4)?,
                started_at: row.get(5)?,
                updated_at: row.get(6)?,
                completed_at: row.get(7)?,
            })
        },
    )?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

struct TaskTransition<'a> {
    task_id: &'a str,
    spawn_turn_id: &'a str,
    label: Option<&'a str>,
    role: Option<&'a str>,
    status: &'a str,
}

impl<'a> TaskTransition<'a> {
    fn from_runtime(runtime: &'a HarnessRuntimeEvent) -> Result<Self, LedgerError> {
        if !matches!(
            runtime.type_,
            HarnessRuntimeEventType::TaskStarted
                | HarnessRuntimeEventType::TaskProgress
                | HarnessRuntimeEventType::TaskUpdated
                | HarnessRuntimeEventType::TaskCompleted
        ) {
            return Err(LedgerError::InvalidEvent(
                "runtime event is not a subagent task transition".into(),
            ));
        }
        let task_id = required("taskId", runtime.payload.task_id.as_deref())?;
        let spawn_turn_id = required("spawnTurnId", runtime.payload.spawn_turn_id.as_deref())?;
        let status = runtime.payload.task_status.ok_or_else(|| {
            LedgerError::InvalidEvent("subagent task event has no taskStatus".into())
        })?;
        let status = task_status_name(status);
        if runtime.type_ == HarnessRuntimeEventType::TaskStarted && status != "working" {
            return Err(LedgerError::InvalidEvent(
                "subagent task.started must be working".into(),
            ));
        }
        if runtime.type_ == HarnessRuntimeEventType::TaskCompleted && !is_terminal(status) {
            return Err(LedgerError::InvalidEvent(
                "subagent task.completed must be terminal".into(),
            ));
        }
        validate_bounded_field("taskId", task_id, MAX_SEMANTIC_LABEL_BYTES)?;
        validate_bounded_field("spawnTurnId", spawn_turn_id, MAX_SEMANTIC_LABEL_BYTES)?;
        validate_bounded_optional(
            "taskLabel",
            runtime.payload.task_label.as_deref(),
            MAX_SEMANTIC_LABEL_BYTES,
        )?;
        validate_bounded_optional(
            "taskRole",
            runtime.payload.task_role.as_deref(),
            MAX_SEMANTIC_LABEL_BYTES,
        )?;
        if runtime.type_ == HarnessRuntimeEventType::TaskStarted
            && runtime
                .payload
                .task_label
                .as_deref()
                .map(str::is_empty)
                .unwrap_or(true)
        {
            return Err(LedgerError::InvalidEvent(
                "subagent task.started needs a display label".into(),
            ));
        }
        Ok(Self {
            task_id,
            spawn_turn_id,
            label: runtime.payload.task_label.as_deref(),
            role: runtime.payload.task_role.as_deref(),
            status,
        })
    }
}

fn required<'a>(field: &str, value: Option<&'a str>) -> Result<&'a str, LedgerError> {
    value
        .filter(|value| !value.is_empty())
        .ok_or_else(|| LedgerError::InvalidEvent(format!("subagent task event has no {field}")))
}

fn is_terminal(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "interrupted")
}

fn task_status_name(status: HarnessRuntimeEventPayloadTaskStatus) -> &'static str {
    match status {
        HarnessRuntimeEventPayloadTaskStatus::Working => "working",
        HarnessRuntimeEventPayloadTaskStatus::Waiting => "waiting",
        HarnessRuntimeEventPayloadTaskStatus::Idle => "idle",
        HarnessRuntimeEventPayloadTaskStatus::Completed => "completed",
        HarnessRuntimeEventPayloadTaskStatus::Failed => "failed",
        HarnessRuntimeEventPayloadTaskStatus::Interrupted => "interrupted",
    }
}
