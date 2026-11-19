use rusqlite::params;

use super::super::conversations::conversation_activity;
use super::super::{db_error, Store};
use super::sql::VISIBLE_TASK_CONVERSATION_SQL;
use super::types::{TaskCursor, TASK_PAGE_DEFAULT, TASK_PAGE_LIMIT};
use super::{TaskPage, TaskSummary};

impl Store {
    pub fn tasks_page(
        &self,
        user_id: &str,
        scope_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<TaskPage, String> {
        self.tasks_page_with_state(user_id, Some(scope_id), cursor, limit, false)
    }

    /// Visible Tasks across every Task thread the user owns: the legacy shared
    /// scope and each personal chat's own thread. `scope_id` is left empty.
    pub fn tasks_page_all(
        &self,
        user_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<TaskPage, String> {
        self.tasks_page_with_state(user_id, None, cursor, limit, false)
    }

    pub fn archived_tasks_page_all(
        &self,
        user_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<TaskPage, String> {
        self.tasks_page_with_state(user_id, None, cursor, limit, true)
    }

    pub fn archived_tasks_page(
        &self,
        user_id: &str,
        scope_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<TaskPage, String> {
        self.tasks_page_with_state(user_id, Some(scope_id), cursor, limit, true)
    }

    fn tasks_page_with_state(
        &self,
        user_id: &str,
        scope_id: Option<&str>,
        cursor: Option<&str>,
        limit: i64,
        archived: bool,
    ) -> Result<TaskPage, String> {
        let cursor = cursor.map(TaskCursor::decode).transpose()?;
        let limit = if limit <= 0 {
            TASK_PAGE_DEFAULT
        } else {
            limit.min(TASK_PAGE_LIMIT)
        };
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT conversation.id,conversation.thread_id,conversation.title, \
                        conversation.state,conversation.binding_state,conversation.updated_at, \
                        agent_label.display_name,model_label.display_name, \
                        EXISTS(SELECT 1 FROM conversation_turns AS turn \
                               WHERE turn.conversation_id=conversation.id \
                                 AND turn.terminal_state IS NULL),conversation.archived_at,conversation.purpose,conversation.bot_appearance \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id=conversation.thread_id \
                 LEFT JOIN harness_display_labels AS agent_label \
                   ON agent_label.user_id=?1 AND agent_label.harness_id=conversation.harness_id \
                  AND agent_label.model_id='' \
                 LEFT JOIN harness_display_labels AS model_label \
                   ON model_label.user_id=?1 AND model_label.harness_id=conversation.harness_id \
                  AND conversation.selected_model_id IS NOT NULL \
                  AND conversation.selected_model_id<>'' \
                  AND model_label.model_id=conversation.selected_model_id \
                 WHERE conversation.user_id=?1 AND (?2 IS NULL OR conversation.thread_id=?2) \
                   AND {VISIBLE_TASK_CONVERSATION_SQL} \
                   AND conversation.deleted_at IS NULL \
                   AND ((?6 AND conversation.archived_at IS NOT NULL) OR (NOT ?6 AND conversation.archived_at IS NULL)) \
                   AND thread.user_id=?1 AND thread.kind='task' \
                   AND thread.state='active' AND thread.deleted_at IS NULL \
                   AND (?3 IS NULL OR conversation.updated_at < ?3 \
                     OR (conversation.updated_at = ?3 AND conversation.id < ?4)) \
                 ORDER BY conversation.updated_at DESC,conversation.id DESC \
                 LIMIT ?5"
            ))
            .map_err(db_error)?;
        let mut tasks = statement
            .query_map(
                params![
                    user_id,
                    scope_id,
                    cursor.as_ref().map(|value| value.updated_at),
                    cursor.as_ref().map(|value| value.conversation_id.as_str()),
                    limit + 1,
                    archived,
                ],
                task_summary_from_row,
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let next_cursor = if tasks.len() as i64 > limit {
            tasks.truncate(limit as usize);
            tasks.last().map(|task| {
                TaskCursor {
                    updated_at: task.updated_at,
                    conversation_id: task.conversation_id.clone(),
                }
                .encode()
            })
        } else {
            None
        };
        Ok(TaskPage {
            scope_id: scope_id.unwrap_or_default().to_string(),
            tasks,
            next_cursor,
        })
    }
}

fn task_summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskSummary> {
    let state: String = row.get(3)?;
    let binding_state: String = row.get(4)?;
    let has_open_turn = row.get::<_, i64>(8)? == 1;
    let id: String = row.get(0)?;
    let purpose: Option<String> = row.get(10)?;
    let appearance = if purpose.as_deref() == Some("personal") {
        let stored: Option<String> = row.get(11)?;
        Some(super::appearance::effective_appearance(
            &id,
            stored.as_deref(),
        ))
    } else {
        None
    };
    Ok(TaskSummary {
        conversation_id: id,
        scope_id: row.get(1)?,
        title: row.get(2)?,
        purpose,
        appearance,
        harness_display_name: row.get(6)?,
        model_display_name: row.get(7)?,
        state: conversation_activity(&state, &binding_state, has_open_turn),
        updated_at: row.get(5)?,
        archived_at: row.get(9)?,
    })
}
