use super::super::*;

#[derive(Clone)]
pub struct ArchivedDeletionData {
    pub conversation_ids: Vec<String>,
    pub staging_names: Vec<String>,
    pub personal_scope: Option<Thread>,
}

impl Store {
    pub fn archived_thread(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<Thread>, String> {
        self.lock_connection()?.query_row(
            "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind FROM threads WHERE id=?1 AND user_id=?2 AND kind='repository' AND state='archived' AND deleted_at IS NULL",
            params![thread_id, user_id], thread_from_row,
        ).optional().map_err(db_error)
    }

    /// Exact-thread data, including tombstoned chats, never a user-wide cutoff.
    pub fn archived_deletion_data(
        &self,
        user: &str,
        thread: &str,
    ) -> Result<ArchivedDeletionData, String> {
        if self.archived_thread(user, thread)?.is_none() {
            return Err("archive not found".into());
        }
        let connection = self.lock_connection()?;
        let conversations = "SELECT id FROM conversations WHERE user_id=?1 AND thread_id=?2";
        let collect = |sql: &str| -> Result<Vec<String>, String> {
            connection
                .prepare(sql)
                .map_err(db_error)?
                .query_map(params![user, thread], |row| row.get(0))
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)
        };
        Ok(ArchivedDeletionData {
            conversation_ids: collect(conversations)?,
            staging_names: collect(&format!("SELECT staging_name FROM artifact_ingests WHERE conversation_id IN ({conversations})"))?,
            personal_scope: None,
        })
    }

    /// Run the same transaction as a preflight before any filesystem mutation.
    /// External references cause failure here, preserving all source data.
    pub fn purge_archived_thread(
        &self,
        user: &str,
        thread: &str,
        preflight: bool,
    ) -> Result<(), String> {
        self.purge_archived_thread_with_cleanup(user, thread, preflight, |_| Ok(()))
    }

    /// The final reference check and file cleanup share the transaction lock.
    /// Two deletions cannot both skip a blob after its last owner disappears.
    pub fn purge_archived_thread_with_cleanup(
        &self,
        user: &str,
        thread: &str,
        preflight: bool,
        cleanup: impl FnOnce(Vec<String>) -> Result<(), String>,
    ) -> Result<(), String> {
        self.purge_archive(user, thread, None, preflight, cleanup)
    }

    pub fn archived_task_scope(
        &self,
        user: &str,
        conversation: &str,
    ) -> Result<Option<String>, String> {
        archived_task_scope_on(&*self.lock_connection()?, user, conversation)
    }

    pub fn archived_task_deletion_data(
        &self,
        user: &str,
        conversation: &str,
    ) -> Result<ArchivedDeletionData, String> {
        let thread = self
            .archived_task_scope(user, conversation)?
            .ok_or("archive not found")?;
        let connection = self.lock_connection()?;
        let personal_scope =
            super::archive_task_purge::personal_scope(&connection, user, &thread, conversation)?;
        let task = personal_scope.is_none().then_some(conversation);
        let conversations = "SELECT id FROM conversations WHERE user_id=?1 AND thread_id=?2 AND (?3 IS NULL OR id=?3)";
        let conversation_ids = connection
            .prepare(conversations)
            .map_err(db_error)?
            .query_map(params![user, thread, task], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        let staging_names = connection
            .prepare(
                &format!("SELECT staging_name FROM artifact_ingests WHERE conversation_id IN ({conversations})"),
            )
            .map_err(db_error)?
            .query_map(params![user,thread,task], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(ArchivedDeletionData {
            conversation_ids,
            staging_names,
            personal_scope,
        })
    }

    pub fn purge_archived_task_with_cleanup(
        &self,
        user: &str,
        conversation: &str,
        preflight: bool,
        cleanup: impl FnOnce(Vec<String>) -> Result<(), String>,
    ) -> Result<(), String> {
        let thread = self
            .archived_task_scope(user, conversation)?
            .ok_or("archive not found")?;
        self.purge_archive(user, &thread, Some(conversation), preflight, cleanup)
    }

    fn purge_archive(
        &self,
        user: &str,
        thread: &str,
        task: Option<&str>,
        preflight: bool,
        cleanup: impl FnOnce(Vec<String>) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let owned = if let Some(conversation) = task {
            i64::from(
                archived_task_scope_on(&transaction, user, conversation)?.as_deref()
                    == Some(thread),
            )
        } else {
            transaction.query_row("SELECT COUNT(*) FROM threads WHERE id=?1 AND user_id=?2 AND kind='repository' AND state='archived' AND deleted_at IS NULL", params![thread,user], |row| row.get::<_,i64>(0)).map_err(db_error)?
        };
        if owned != 1 {
            return Err("archive not found".into());
        }
        let personal = match task {
            Some(conversation) => {
                super::archive_task_purge::personal_scope(&transaction, user, thread, conversation)?
                    .is_some()
            }
            None => false,
        };
        let task = if personal { None } else { task };
        let candidates = {
            let mut statement = transaction.prepare("SELECT DISTINCT storage_path FROM artifact_objects WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id=?1 AND thread_id=?2 AND (?3 IS NULL OR id=?3))").map_err(db_error)?;
            let rows = statement
                .query_map(params![user, thread, task], |row| row.get::<_, String>(0))
                .map_err(db_error)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?
        };
        super::archive_delete_rows::purge(&transaction, user, thread, task)?;
        if personal {
            transaction.execute("DELETE FROM threads WHERE id=?1 AND user_id=?2 AND kind='task' AND state='active'",params![thread,user]).map_err(db_error)?;
        }
        if preflight {
            transaction.rollback().map_err(db_error)
        } else {
            let mut unshared = Vec::new();
            for path in candidates {
                let remaining = transaction
                    .query_row(
                        "SELECT COUNT(*) FROM artifact_objects WHERE storage_path=?1",
                        [&path],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(db_error)?;
                if remaining == 0 {
                    unshared.push(path);
                }
            }
            cleanup(unshared)?;
            transaction.commit().map_err(db_error)
        }
    }

    pub fn archive_branch_is_exclusive(&self, user: &str, thread: &Thread) -> Result<bool, String> {
        if thread.branch != thread.id {
            return Ok(false);
        }
        let count = self.lock_connection()?.query_row(
            "SELECT COUNT(*) FROM threads WHERE repository_id=?1 AND branch=?2 AND id<>?3 AND deleted_at IS NULL",
            params![thread.repository_id,thread.branch,thread.id], |row| row.get::<_,i64>(0),
        ).map_err(db_error)?;
        Ok(count == 0 && self.archived_thread(user, &thread.id)?.is_some())
    }
}

fn archived_task_scope_on(
    connection: &rusqlite::Connection,
    user: &str,
    id: &str,
) -> Result<Option<String>, String> {
    connection.query_row(&format!(
        "SELECT thread.id FROM conversations AS conversation
         JOIN threads AS thread ON thread.id=conversation.thread_id
         WHERE conversation.id=?1 AND conversation.user_id=?2 AND conversation.archived_at IS NOT NULL
           AND conversation.deleted_at IS NULL AND thread.user_id=?2 AND thread.kind='task'
           AND thread.deleted_at IS NULL AND {}",crate::store::tasks::VISIBLE_TASK_CONVERSATION_SQL),
        params![id,user],|row|row.get(0)).optional().map_err(db_error)
}
