use std::collections::HashMap;

use rusqlite::{params, params_from_iter, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;

use super::conversations::{conversation_activity, ConversationListActivity};
use super::{db_error, thread_from_row, Store, Thread, ThreadKind};

pub(crate) const WORK_CONTEXT_FILE_LIMIT: i64 = 100;
pub(crate) const WORK_CONTEXT_BYTE_LIMIT: i64 = 100 * 1024 * 1024;
pub(crate) const WORK_PROJECT_PAGE_LIMIT: i64 = 100;
const WORK_PROJECT_PAGE_DEFAULT: i64 = 50;
const WORK_RECENT_TASK_LIMIT: i64 = 10;
const WORK_STANDALONE_TASK_LIMIT: i64 = 100;
const WORK_CURSOR_PREFIX: &str = "v1";
const WORK_CURSOR_ID_LIMIT: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkScopeRecord {
    pub thread: Thread,
    pub category: String,
    pub instructions: String,
    pub context_revision: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkContextRecord {
    pub id: String,
    pub display_name: String,
    pub media_type: String,
    pub byte_count: i64,
    pub sha256: String,
    pub relative_path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkTaskSummary {
    pub conversation_id: String,
    pub scope_id: String,
    pub project_id: Option<String>,
    pub title: String,
    pub harness_display_name: Option<String>,
    pub model_display_name: Option<String>,
    pub state: ConversationListActivity,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkProjectSummary {
    pub id: String,
    pub name: String,
    pub category: String,
    pub updated_at: i64,
    pub context_count: i64,
    pub recent_tasks: Vec<WorkTaskSummary>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkWorkspacePage {
    pub inbox_scope_id: String,
    pub projects: Vec<WorkProjectSummary>,
    pub standalone_tasks: Vec<WorkTaskSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WorkProjectCursor {
    updated_at: i64,
    project_id: String,
}

impl WorkProjectCursor {
    fn encode(&self) -> String {
        format!(
            "{WORK_CURSOR_PREFIX}:{}:{}",
            self.updated_at, self.project_id
        )
    }

    fn decode(value: &str) -> Result<Self, String> {
        let invalid = || "Work project cursor is malformed".to_string();
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(WORK_CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let project_id = parts.next().ok_or_else(invalid)?;
        if project_id.is_empty() || project_id.len() > WORK_CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at,
            project_id: project_id.to_string(),
        })
    }
}

impl Store {
    pub(crate) fn work_inbox(&self, user_id: &str) -> Result<Option<Thread>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        select_work_inbox(&connection, user_id)
    }

    /// Insert the caller's candidate inbox without replacing a concurrent
    /// winner. The bool is true only when this candidate owns the durable row.
    pub(crate) fn ensure_work_inbox(
        &self,
        user_id: &str,
        candidate: &Thread,
    ) -> Result<(Thread, bool), String> {
        require_new_work_scope(candidate, ThreadKind::WorkInbox)?;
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
                 ) VALUES(?1,NULL,?2,?3,0,?4,?5,?6,'',?7,'active',NULL,NULL,'work_inbox') \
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
        if inserted {
            transaction
                .execute(
                    "INSERT INTO work_scope_metadata( \
                       thread_id,user_id,category,instructions,context_revision,created_at,updated_at \
                     ) VALUES(?1,?2,'','',0,?3,?4)",
                    params![
                        candidate.id,
                        user_id,
                        candidate.created_at,
                        candidate.updated_at,
                    ],
                )
                .map_err(db_error)?;
        }
        let inbox = select_work_inbox(&transaction, user_id)?
            .ok_or_else(|| "Work inbox could not be created".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok((inbox, inserted))
    }

    /// Return one bounded Work navigation page. This uses a fixed number of
    /// statements regardless of project count, so sidebar hydration cannot
    /// degrade into an N+1 scan.
    pub(crate) fn work_workspace_page(
        &self,
        user_id: &str,
        inbox_scope_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<WorkWorkspacePage, String> {
        let cursor = cursor.map(WorkProjectCursor::decode).transpose()?;
        let limit = if limit <= 0 {
            WORK_PROJECT_PAGE_DEFAULT
        } else {
            limit.min(WORK_PROJECT_PAGE_LIMIT)
        };
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;

        let mut project_statement = connection
            .prepare(
                "SELECT thread.id,thread.title,metadata.category,thread.updated_at, \
                        COUNT(context.id) \
                 FROM threads AS thread \
                 JOIN work_scope_metadata AS metadata \
                   ON metadata.thread_id=thread.id AND metadata.user_id=?1 \
                 LEFT JOIN work_context_items AS context \
                   ON context.thread_id=thread.id AND context.user_id=?1 \
                  AND context.deleted_at IS NULL \
                 WHERE thread.user_id=?1 AND thread.kind='work_project' \
                   AND thread.state='active' AND thread.deleted_at IS NULL \
                   AND (?2 IS NULL OR thread.updated_at < ?2 \
                     OR (thread.updated_at = ?2 AND thread.id < ?3)) \
                 GROUP BY thread.id,thread.title,metadata.category,thread.updated_at \
                 ORDER BY thread.updated_at DESC,thread.id DESC \
                 LIMIT ?4",
            )
            .map_err(db_error)?;
        let mut projects = project_statement
            .query_map(
                params![
                    user_id,
                    cursor.as_ref().map(|value| value.updated_at),
                    cursor.as_ref().map(|value| value.project_id.as_str()),
                    limit + 1,
                ],
                |row| {
                    Ok(WorkProjectSummary {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        category: row.get(2)?,
                        updated_at: row.get(3)?,
                        context_count: row.get(4)?,
                        recent_tasks: Vec::new(),
                    })
                },
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let next_cursor = if projects.len() as i64 > limit {
            projects.truncate(limit as usize);
            projects.last().map(|project| {
                WorkProjectCursor {
                    updated_at: project.updated_at,
                    project_id: project.id.clone(),
                }
                .encode()
            })
        } else {
            None
        };

        if !projects.is_empty() {
            let placeholders = std::iter::repeat_n("?", projects.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "WITH ranked AS ( \
                   SELECT conversation.id,conversation.thread_id,conversation.title, \
                          conversation.harness_id,conversation.selected_model_id, \
                          conversation.state,conversation.binding_state,conversation.updated_at, \
                          ROW_NUMBER() OVER( \
                            PARTITION BY conversation.thread_id \
                            ORDER BY conversation.updated_at DESC,conversation.id DESC \
                          ) AS rank \
                   FROM conversations AS conversation \
                   WHERE conversation.user_id=? AND conversation.deleted_at IS NULL \
                     AND conversation.thread_id IN ({placeholders}) \
                 ) \
                 SELECT ranked.id,ranked.thread_id,ranked.title,ranked.state, \
                        ranked.binding_state,ranked.updated_at, \
                        agent_label.display_name,model_label.display_name, \
                        EXISTS(SELECT 1 FROM conversation_turns AS turn \
                               WHERE turn.conversation_id=ranked.id \
                                 AND turn.terminal_state IS NULL) \
                 FROM ranked \
                 LEFT JOIN harness_display_labels AS agent_label \
                   ON agent_label.user_id=? AND agent_label.harness_id=ranked.harness_id \
                  AND agent_label.model_id='' \
                 LEFT JOIN harness_display_labels AS model_label \
                   ON model_label.user_id=? AND model_label.harness_id=ranked.harness_id \
                  AND ranked.selected_model_id IS NOT NULL \
                  AND ranked.selected_model_id<>'' \
                  AND model_label.model_id=ranked.selected_model_id \
                 WHERE ranked.rank<=? \
                 ORDER BY ranked.thread_id,ranked.updated_at DESC,ranked.id DESC"
            );
            let mut values = Vec::with_capacity(projects.len() + 4);
            values.push(rusqlite::types::Value::Text(user_id.to_string()));
            values.extend(
                projects
                    .iter()
                    .map(|project| rusqlite::types::Value::Text(project.id.clone())),
            );
            values.push(rusqlite::types::Value::Text(user_id.to_string()));
            values.push(rusqlite::types::Value::Text(user_id.to_string()));
            values.push(rusqlite::types::Value::Integer(WORK_RECENT_TASK_LIMIT));
            let mut task_statement = connection.prepare(&sql).map_err(db_error)?;
            let tasks = task_statement
                .query_map(params_from_iter(values), |row| {
                    task_summary_from_row(row, true)
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            let mut by_project: HashMap<String, Vec<WorkTaskSummary>> = HashMap::new();
            for task in tasks {
                by_project
                    .entry(task.scope_id.clone())
                    .or_default()
                    .push(task);
            }
            for project in &mut projects {
                project.recent_tasks = by_project.remove(&project.id).unwrap_or_default();
            }
        }

        let mut standalone_statement = connection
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
                   AND conversation.deleted_at IS NULL \
                   AND thread.user_id=?1 AND thread.kind='work_inbox' \
                   AND thread.state='active' AND thread.deleted_at IS NULL \
                 ORDER BY conversation.updated_at DESC,conversation.id DESC \
                 LIMIT ?3",
            )
            .map_err(db_error)?;
        let standalone_tasks = standalone_statement
            .query_map(
                params![user_id, inbox_scope_id, WORK_STANDALONE_TASK_LIMIT],
                |row| task_summary_from_row(row, false),
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        Ok(WorkWorkspacePage {
            inbox_scope_id: inbox_scope_id.to_string(),
            projects,
            standalone_tasks,
            next_cursor,
        })
    }

    pub(crate) fn insert_work_project(
        &self,
        user_id: &str,
        thread: &Thread,
        category: &str,
    ) -> Result<(), String> {
        require_new_work_scope(thread, ThreadKind::WorkProject)?;
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        insert_work_thread(&transaction, user_id, thread)?;
        transaction
            .execute(
                "INSERT INTO work_scope_metadata( \
                   thread_id,user_id,category,instructions,context_revision,created_at,updated_at \
                 ) VALUES(?1,?2,?3,'',0,?4,?5)",
                params![
                    thread.id,
                    user_id,
                    category,
                    thread.created_at,
                    thread.updated_at,
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    pub(crate) fn work_project(
        &self,
        user_id: &str,
        project_id: &str,
    ) -> Result<Option<WorkScopeRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        connection
            .query_row(
                "SELECT \
                   thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path, \
                   thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state, \
                   thread.archive_commit,thread.archived_at,thread.kind, \
                   metadata.category,metadata.instructions,metadata.context_revision \
                 FROM threads AS thread \
                 JOIN work_scope_metadata AS metadata ON metadata.thread_id=thread.id \
                 WHERE thread.id=?1 AND thread.user_id=?2 AND metadata.user_id=?2 \
                   AND thread.kind='work_project' AND thread.state='active' \
                   AND thread.deleted_at IS NULL",
                params![project_id, user_id],
                |row| {
                    Ok(WorkScopeRecord {
                        thread: thread_from_row(row)?,
                        category: row.get(13)?,
                        instructions: row.get(14)?,
                        context_revision: row.get(15)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub(crate) fn save_work_instructions(
        &self,
        user_id: &str,
        project_id: &str,
        instructions: &str,
        expected_revision: i64,
        now: i64,
    ) -> Result<i64, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE work_scope_metadata SET \
                   instructions=?1,context_revision=context_revision+1,updated_at=?2 \
                 WHERE thread_id=?3 AND user_id=?4 AND context_revision=?5 \
                   AND EXISTS( \
                     SELECT 1 FROM threads \
                     WHERE id=?3 AND user_id=?4 AND kind='work_project' \
                       AND state='active' AND deleted_at IS NULL \
                   )",
                params![instructions, now, project_id, user_id, expected_revision],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("work project revision conflict".to_string());
        }
        transaction
            .execute(
                "UPDATE threads SET updated_at=?1,last_active=?1 \
                 WHERE id=?2 AND user_id=?3 AND kind='work_project' \
                   AND state='active' AND deleted_at IS NULL",
                params![now, project_id, user_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(expected_revision + 1)
    }

    pub(crate) fn work_context_items(
        &self,
        user_id: &str,
        project_id: &str,
    ) -> Result<Vec<WorkContextRecord>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id,display_name,media_type,byte_count,sha256,relative_path,created_at \
                 FROM work_context_items \
                 WHERE thread_id=?1 AND user_id=?2 AND deleted_at IS NULL \
                 ORDER BY created_at,id",
            )
            .map_err(db_error)?;
        let items = statement
            .query_map(params![project_id, user_id], work_context_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(items)
    }

    pub(crate) fn insert_work_context_item(
        &self,
        user_id: &str,
        project_id: &str,
        item: &WorkContextRecord,
        now: i64,
    ) -> Result<i64, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS( \
                   SELECT 1 FROM threads \
                   WHERE id=?1 AND user_id=?2 AND kind='work_project' \
                     AND state='active' AND deleted_at IS NULL \
                 )",
                params![project_id, user_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !exists {
            return Err("unknown Work project".to_string());
        }
        let (count, bytes): (i64, i64) = transaction
            .query_row(
                "SELECT COUNT(*),COALESCE(SUM(byte_count),0) \
                 FROM work_context_items \
                 WHERE thread_id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![project_id, user_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;
        if count >= WORK_CONTEXT_FILE_LIMIT
            || bytes.saturating_add(item.byte_count) > WORK_CONTEXT_BYTE_LIMIT
        {
            return Err("work project context limit reached".to_string());
        }
        transaction
            .execute(
                "INSERT INTO work_context_items( \
                   id,thread_id,user_id,display_name,media_type,byte_count,sha256,relative_path,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![
                    item.id,
                    project_id,
                    user_id,
                    item.display_name,
                    item.media_type,
                    item.byte_count,
                    item.sha256,
                    item.relative_path,
                    item.created_at,
                ],
            )
            .map_err(db_error)?;
        let revision = bump_context_revision(&transaction, user_id, project_id, now)?;
        transaction.commit().map_err(db_error)?;
        Ok(revision)
    }

    pub(crate) fn remove_work_context_item(
        &self,
        user_id: &str,
        project_id: &str,
        context_id: &str,
        now: i64,
    ) -> Result<Option<(WorkContextRecord, i64)>, String> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let item = transaction
            .query_row(
                "SELECT id,display_name,media_type,byte_count,sha256,relative_path,created_at \
                 FROM work_context_items \
                 WHERE id=?1 AND thread_id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![context_id, project_id, user_id],
                work_context_from_row,
            )
            .optional()
            .map_err(db_error)?;
        let Some(item) = item else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        transaction
            .execute(
                "UPDATE work_context_items SET deleted_at=?1 \
                 WHERE id=?2 AND thread_id=?3 AND user_id=?4 AND deleted_at IS NULL",
                params![now, context_id, project_id, user_id],
            )
            .map_err(db_error)?;
        let revision = bump_context_revision(&transaction, user_id, project_id, now)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some((item, revision)))
    }
}

fn require_new_work_scope(thread: &Thread, kind: ThreadKind) -> Result<(), String> {
    if thread.kind != kind
        || thread.repository_id.is_some()
        || !thread.branch.is_empty()
        || thread.worktree_path.is_empty()
        || thread.state != "active"
    {
        return Err("invalid Work project".to_string());
    }
    Ok(())
}

fn select_work_inbox(
    connection: &rusqlite::Connection,
    user_id: &str,
) -> Result<Option<Thread>, String> {
    connection
        .query_row(
            "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned, \
                    created_at,updated_at,state,archive_commit,archived_at,kind \
             FROM threads \
             WHERE user_id=?1 AND kind='work_inbox' AND state='active' \
               AND deleted_at IS NULL",
            params![user_id],
            thread_from_row,
        )
        .optional()
        .map_err(db_error)
}

fn task_summary_from_row(
    row: &rusqlite::Row<'_>,
    project_backed: bool,
) -> rusqlite::Result<WorkTaskSummary> {
    let scope_id: String = row.get(1)?;
    let state: String = row.get(3)?;
    let binding_state: String = row.get(4)?;
    let has_open_turn = row.get::<_, i64>(8)? == 1;
    Ok(WorkTaskSummary {
        conversation_id: row.get(0)?,
        scope_id: scope_id.clone(),
        project_id: project_backed.then_some(scope_id),
        title: row.get(2)?,
        harness_display_name: row.get(6)?,
        model_display_name: row.get(7)?,
        state: conversation_activity(&state, &binding_state, has_open_turn),
        updated_at: row.get(5)?,
    })
}

fn insert_work_thread(
    transaction: &Transaction<'_>,
    user_id: &str,
    thread: &Thread,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO threads( \
               id,repository_id,user_id,title,pinned,last_active,created_at,updated_at, \
               branch,worktree_path,state,archive_commit,archived_at,kind \
             ) VALUES(?1,NULL,?2,?3,?4,?5,?6,?7,'',?8,?9,?10,?11,'work_project')",
            params![
                thread.id,
                user_id,
                thread.title,
                thread.pinned,
                thread.last_active,
                thread.created_at,
                thread.updated_at,
                thread.worktree_path,
                thread.state,
                thread.archive_commit,
                thread.archived_at,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

fn bump_context_revision(
    transaction: &Transaction<'_>,
    user_id: &str,
    project_id: &str,
    now: i64,
) -> Result<i64, String> {
    transaction
        .execute(
            "UPDATE work_scope_metadata SET \
               context_revision=context_revision+1,updated_at=?1 \
             WHERE thread_id=?2 AND user_id=?3",
            params![now, project_id, user_id],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "UPDATE threads SET updated_at=?1,last_active=?1 \
             WHERE id=?2 AND user_id=?3 AND kind='work_project' \
               AND state='active' AND deleted_at IS NULL",
            params![now, project_id, user_id],
        )
        .map_err(db_error)?;
    transaction
        .query_row(
            "SELECT context_revision FROM work_scope_metadata \
             WHERE thread_id=?1 AND user_id=?2",
            params![project_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)
}

fn work_context_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkContextRecord> {
    Ok(WorkContextRecord {
        id: row.get(0)?,
        display_name: row.get(1)?,
        media_type: row.get(2)?,
        byte_count: row.get(3)?,
        sha256: row.get(4)?,
        relative_path: row.get(5)?,
        created_at: row.get(6)?,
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

    fn project_thread() -> Thread {
        Thread {
            id: Uuid::new_v4().to_string(),
            repository_id: None,
            kind: ThreadKind::WorkProject,
            title: "Launch plan".into(),
            branch: String::new(),
            worktree_path: "/managed/work/project".into(),
            last_active: 1,
            pinned: false,
            created_at: 1,
            updated_at: 1,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        }
    }

    fn work_thread(kind: ThreadKind, title: &str, updated_at: i64) -> Thread {
        Thread {
            id: Uuid::new_v4().to_string(),
            repository_id: None,
            kind,
            title: title.into(),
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

    fn insert_conversation(
        store: &Store,
        user_id: &str,
        thread_id: &str,
        id: &str,
        updated_at: i64,
    ) {
        store
            .connection
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO conversations( \
                   id,thread_id,user_id,title,harness_id,selected_model_id,state, \
                   title_source,created_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,'codex','gpt-5','ready','generated',?5,?5)",
                params![id, thread_id, user_id, format!("Task {id}"), updated_at],
            )
            .unwrap();
    }

    fn context_item(id: usize, byte_count: i64) -> WorkContextRecord {
        WorkContextRecord {
            id: format!("context-{id}"),
            display_name: format!("context-{id}.txt"),
            media_type: "text/plain".into(),
            byte_count,
            sha256: format!("digest-{id}"),
            relative_path: format!("context/context-{id}.txt"),
            created_at: id as i64,
        }
    }

    #[test]
    fn work_project_writes_are_owned_versioned_and_hidden_from_code() {
        let store = store_with_user();
        let project = project_thread();
        store
            .insert_work_project("user-1", &project, "Planning")
            .unwrap();

        let saved = store.work_project("user-1", &project.id).unwrap().unwrap();
        assert_eq!(saved.category, "Planning");
        assert_eq!(saved.context_revision, 0);
        assert!(store
            .work_project("another-user", &project.id)
            .unwrap()
            .is_none());
        assert!(store.load_workspace("user-1").unwrap().threads.is_empty());
        assert!(store.registered_roots("user-1").unwrap().is_empty());

        assert_eq!(
            store
                .save_work_instructions("user-1", &project.id, "Use concise tables.", 0, 2)
                .unwrap(),
            1
        );
        assert!(store
            .save_work_instructions("user-1", &project.id, "Stale edit", 0, 3)
            .is_err());
        let saved = store.work_project("user-1", &project.id).unwrap().unwrap();
        assert_eq!(saved.instructions, "Use concise tables.");
        assert_eq!(saved.context_revision, 1);
        assert_eq!(saved.thread.updated_at, 2);
    }

    #[test]
    fn context_quota_and_tombstone_updates_are_atomic() {
        let store = store_with_user();
        let project = project_thread();
        store
            .insert_work_project("user-1", &project, "Research")
            .unwrap();
        for id in 0..10 {
            store
                .insert_work_context_item(
                    "user-1",
                    &project.id,
                    &context_item(id, 10 * 1024 * 1024),
                    id as i64 + 2,
                )
                .unwrap();
        }
        assert!(store
            .insert_work_context_item("user-1", &project.id, &context_item(10, 1), 20,)
            .is_err());
        assert_eq!(
            store
                .work_context_items("user-1", &project.id)
                .unwrap()
                .len(),
            10
        );

        let removed = store
            .remove_work_context_item("user-1", &project.id, "context-0", 21)
            .unwrap()
            .unwrap();
        assert_eq!(removed.0.id, "context-0");
        assert_eq!(removed.1, 11);
        assert_eq!(
            store
                .work_context_items("user-1", &project.id)
                .unwrap()
                .len(),
            9
        );
        assert!(store
            .remove_work_context_item("user-1", &project.id, "context-0", 22)
            .unwrap()
            .is_none());
    }

    #[test]
    fn work_inbox_creation_keeps_the_first_candidate_and_is_user_scoped() {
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
        let first = work_thread(ThreadKind::WorkInbox, "Tasks", 1);
        let second = work_thread(ThreadKind::WorkInbox, "Tasks", 2);
        let other = work_thread(ThreadKind::WorkInbox, "Tasks", 3);

        let (winner, inserted) = store.ensure_work_inbox("user-1", &first).unwrap();
        assert!(inserted);
        assert_eq!(winner.id, first.id);
        let (winner, inserted) = store.ensure_work_inbox("user-1", &second).unwrap();
        assert!(!inserted);
        assert_eq!(winner.id, first.id);
        let (other_winner, inserted) = store.ensure_work_inbox("user-2", &other).unwrap();
        assert!(inserted);
        assert_eq!(other_winner.id, other.id);
        assert_eq!(store.work_inbox("user-1").unwrap().unwrap().id, first.id);
    }

    #[test]
    fn workspace_projection_is_bounded_ordered_and_isolated() {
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
        let inbox = work_thread(ThreadKind::WorkInbox, "Tasks", 1);
        store.ensure_work_inbox("user-1", &inbox).unwrap();
        let other_inbox = work_thread(ThreadKind::WorkInbox, "Tasks", 1);
        store.ensure_work_inbox("user-2", &other_inbox).unwrap();

        let newest = work_thread(ThreadKind::WorkProject, "Newest", 30);
        let middle = work_thread(ThreadKind::WorkProject, "Middle", 20);
        let oldest = work_thread(ThreadKind::WorkProject, "Oldest", 10);
        for project in [&newest, &middle, &oldest] {
            store
                .insert_work_project("user-1", project, "Planning")
                .unwrap();
        }
        let foreign = work_thread(ThreadKind::WorkProject, "Foreign", 40);
        store
            .insert_work_project("user-2", &foreign, "Private")
            .unwrap();

        for index in 0..12 {
            insert_conversation(
                &store,
                "user-1",
                &newest.id,
                &format!("project-task-{index:02}"),
                100 + index,
            );
        }
        insert_conversation(&store, "user-1", &inbox.id, "standalone", 200);
        insert_conversation(&store, "user-2", &foreign.id, "foreign-project", 300);
        insert_conversation(&store, "user-2", &other_inbox.id, "foreign-task", 300);
        store
            .connection
            .lock()
            .unwrap()
            .execute_batch(
                "INSERT INTO harness_display_labels(user_id,harness_id,model_id,display_name,updated_at) \
                   VALUES('user-1','codex','','Codex',1); \
                 INSERT INTO harness_display_labels(user_id,harness_id,model_id,display_name,updated_at) \
                   VALUES('user-1','codex','gpt-5','GPT-5',1);",
            )
            .unwrap();

        let first = store
            .work_workspace_page("user-1", &inbox.id, None, 2)
            .unwrap();
        assert_eq!(
            first
                .projects
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Newest", "Middle"]
        );
        assert_eq!(first.projects[0].recent_tasks.len(), 10);
        assert_eq!(
            first.projects[0].recent_tasks[0]
                .harness_display_name
                .as_deref(),
            Some("Codex")
        );
        assert_eq!(
            first.projects[0].recent_tasks[0]
                .model_display_name
                .as_deref(),
            Some("GPT-5")
        );
        assert_eq!(first.standalone_tasks.len(), 1);
        assert_eq!(first.standalone_tasks[0].project_id, None);
        assert!(first.next_cursor.is_some());

        let second = store
            .work_workspace_page("user-1", &inbox.id, first.next_cursor.as_deref(), 2)
            .unwrap();
        assert_eq!(second.projects.len(), 1);
        assert_eq!(second.projects[0].name, "Oldest");
        assert!(second.next_cursor.is_none());
        assert!(store
            .work_workspace_page("user-1", &inbox.id, Some("invalid"), 2)
            .is_err());
    }
}
