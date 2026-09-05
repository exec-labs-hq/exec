use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;

use super::conversations::{conversation_activity, ConversationListActivity};
use super::{db_error, thread_from_row, Store, Thread, ThreadKind};

const TASK_PAGE_LIMIT: i64 = 100;
const TASK_PAGE_DEFAULT: i64 = 50;
const TASK_CURSOR_PREFIX: &str = "v1";
const TASK_CURSOR_ID_LIMIT: usize = 128;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskSummary {
    pub conversation_id: String,
    pub scope_id: String,
    pub title: String,
    pub harness_display_name: Option<String>,
    pub model_display_name: Option<String>,
    pub state: ConversationListActivity,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskPage {
    pub scope_id: String,
    pub tasks: Vec<TaskSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TaskCursor {
    updated_at: i64,
    conversation_id: String,
}

impl TaskCursor {
    fn encode(&self) -> String {
        format!(
            "{TASK_CURSOR_PREFIX}:{}:{}",
            self.updated_at, self.conversation_id
        )
    }

    fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Task cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(TASK_CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let conversation_id = parts.next().ok_or_else(invalid)?;
        if conversation_id.is_empty() || conversation_id.len() > TASK_CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at,
            conversation_id: conversation_id.to_string(),
        })
    }
}

impl Store {
    pub(crate) fn task_scope(&self, user_id: &str) -> Result<Option<Thread>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        select_task_scope(&connection, user_id)
    }

    /// Insert the caller's candidate Task scope without replacing a concurrent
    /// winner. The bool is true only when this candidate owns the durable row.
    pub(crate) fn ensure_task_scope(
        &self,
        user_id: &str,
        candidate: &Thread,
    ) -> Result<(Thread, bool), String> {
        require_new_task_scope(candidate)?;
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let inserted = transaction
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at, \
                   branch,worktree_path,state,archive_commit,archived_at,kind \
                 ) VALUES(?1,NULL,?2,?3,0,?4,?5,?6,'',?7,'active',NULL,NULL,'task') \
                 ON CONFLICT DO NOTHING",
                params![
                    candidate.id,
                    user_id,
                    candidate.title,
                    candidate.last_active,
                    candidate.created_at,
                    candidate.updated_at,
                    candidate.worktree_path,
                ],
            )
            .map_err(db_error)?
            == 1;
        let scope = select_task_scope(&transaction, user_id)?
            .ok_or_else(|| "Task scope could not be created".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok((scope, inserted))
    }

    pub(crate) fn tasks_page(
        &self,
        user_id: &str,
        scope_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<TaskPage, String> {
        let cursor = cursor.map(TaskCursor::decode).transpose()?;
        let limit = if limit <= 0 {
            TASK_PAGE_DEFAULT
        } else {
            limit.min(TASK_PAGE_LIMIT)
        };
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT conversation.id,conversation.thread_id,conversation.title, \
                        conversation.state,conversation.binding_state,conversation.updated_at, \
                        agent_label.display_name,model_label.display_name, \
                        EXISTS(SELECT 1 FROM conversation_turns AS turn \
                               WHERE turn.conversation_id=conversation.id \
                                 AND turn.terminal_state IS NULL) \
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
                 WHERE conversation.user_id=?1 AND conversation.thread_id=?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id=?1 AND thread.kind='task' \
                   AND thread.state='active' AND thread.deleted_at IS NULL \
                   AND (?3 IS NULL OR conversation.updated_at < ?3 \
                     OR (conversation.updated_at = ?3 AND conversation.id < ?4)) \
                 ORDER BY conversation.updated_at DESC,conversation.id DESC \
                 LIMIT ?5",
            )
            .map_err(db_error)?;
        let mut tasks = statement
            .query_map(
                params![
                    user_id,
                    scope_id,
                    cursor.as_ref().map(|value| value.updated_at),
                    cursor.as_ref().map(|value| value.conversation_id.as_str()),
                    limit + 1,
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
            scope_id: scope_id.to_string(),
            tasks,
            next_cursor,
        })
    }

    /// Validate that the caller is about to archive a currently visible
    /// standalone Task, before the runtime closes its coding session.
    pub(crate) fn task_archive_candidate(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<String, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let thread_id: Option<String> = connection
            .query_row(
                "SELECT thread.id \
                 FROM conversations AS conversation \
                 JOIN threads AS thread ON thread.id = conversation.thread_id \
                 WHERE conversation.id = ?1 AND conversation.user_id = ?2 \
                   AND conversation.deleted_at IS NULL AND conversation.archived_at IS NULL \
                   AND thread.user_id = ?2 AND thread.kind = 'task' \
                   AND thread.state = 'active' AND thread.deleted_at IS NULL",
                params![conversation_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        thread_id.ok_or_else(|| "unknown active Task".to_string())
    }

    pub(crate) fn live_task_scope_paths(&self) -> Result<Vec<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT worktree_path FROM threads \
                 WHERE kind='task' AND state='active' AND deleted_at IS NULL",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }
}

fn require_new_task_scope(thread: &Thread) -> Result<(), String> {
    if thread.kind != ThreadKind::Task
        || thread.repository_id.is_some()
        || !thread.branch.is_empty()
        || thread.worktree_path.is_empty()
        || thread.state != "active"
    {
        return Err("invalid Task scope".to_string());
    }
    Ok(())
}

fn select_task_scope(
    connection: &rusqlite::Connection,
    user_id: &str,
) -> Result<Option<Thread>, String> {
    connection
        .query_row(
            "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned, \
                    created_at,updated_at,state,archive_commit,archived_at,kind \
             FROM threads \
             WHERE user_id=?1 AND kind='task' AND state='active' \
               AND deleted_at IS NULL",
            params![user_id],
            thread_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn task_summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskSummary> {
    let state: String = row.get(3)?;
    let binding_state: String = row.get(4)?;
    let has_open_turn = row.get::<_, i64>(8)? == 1;
    Ok(TaskSummary {
        conversation_id: row.get(0)?,
        scope_id: row.get(1)?,
        title: row.get(2)?,
        harness_display_name: row.get(6)?,
        model_display_name: row.get(7)?,
        state: conversation_activity(&state, &binding_state, has_open_turn),
        updated_at: row.get(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn store_with_user() -> Store {
        let store = Store::open_in_memory().unwrap();
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) \
                 VALUES('user-1','person@example.com',1,1)",
                [],
            )
            .unwrap();
        store
    }

    fn task_thread(updated_at: i64) -> Thread {
        Thread {
            id: Uuid::new_v4().to_string(),
            repository_id: None,
            kind: ThreadKind::Task,
            title: "Tasks".into(),
            branch: String::new(),
            worktree_path: format!("/managed/work/{}", Uuid::new_v4()),
            last_active: updated_at,
            pinned: false,
            created_at: updated_at,
            updated_at,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        }
    }

    fn insert_conversation(store: &Store, scope_id: &str, id: &str, title: &str, updated_at: i64) {
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO conversations( \
                   id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at \
                 ) VALUES(?1,?2,'user-1',?3,'codex','generated','idle',?4,?4)",
                params![id, scope_id, title, updated_at],
            )
            .unwrap();
    }

    #[test]
    fn task_scope_creation_keeps_the_first_candidate_and_is_user_scoped() {
        let store = store_with_user();
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) \
                 VALUES('user-2','other@example.com',1,1)",
                [],
            )
            .unwrap();

        let first = task_thread(1);
        let second = task_thread(2);
        let other = task_thread(3);

        let (winner, inserted) = store.ensure_task_scope("user-1", &first).unwrap();
        assert!(inserted);
        assert_eq!(winner.id, first.id);
        let (winner, inserted) = store.ensure_task_scope("user-1", &second).unwrap();
        assert!(!inserted);
        assert_eq!(winner.id, first.id);
        let (other_winner, inserted) = store.ensure_task_scope("user-2", &other).unwrap();
        assert!(inserted);
        assert_eq!(other_winner.id, other.id);
        assert_eq!(store.task_scope("user-1").unwrap().unwrap().id, first.id);
        assert_eq!(store.live_task_scope_paths().unwrap().len(), 2);
    }

    #[test]
    fn task_page_is_bounded_ordered_and_cursor_paged() {
        let store = store_with_user();
        let scope = task_thread(1);
        store.ensure_task_scope("user-1", &scope).unwrap();
        insert_conversation(&store, &scope.id, "task-newest", "Newest", 30);
        insert_conversation(&store, &scope.id, "task-middle", "Middle", 20);
        insert_conversation(&store, &scope.id, "task-oldest", "Oldest", 10);

        let first = store.tasks_page("user-1", &scope.id, None, 2).unwrap();
        assert_eq!(
            first
                .tasks
                .iter()
                .map(|task| task.title.as_str())
                .collect::<Vec<_>>(),
            vec!["Newest", "Middle"]
        );
        assert!(first.next_cursor.is_some());

        let second = store
            .tasks_page("user-1", &scope.id, first.next_cursor.as_deref(), 2)
            .unwrap();
        assert_eq!(second.tasks.len(), 1);
        assert_eq!(second.tasks[0].title, "Oldest");
        assert!(second.next_cursor.is_none());
        assert!(store
            .tasks_page("user-1", &scope.id, Some("bad"), 2)
            .is_err());
    }
}
