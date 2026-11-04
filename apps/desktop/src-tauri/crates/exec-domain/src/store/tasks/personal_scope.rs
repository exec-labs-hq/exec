//! The one owned personal chat scope a resource Open or Save is allowed to touch.
use rusqlite::{params, OptionalExtension};

use super::super::{db_error, thread_from_row, Store, Thread};
use super::sql::PERSONAL_TASK_THREAD_SQL;

/// Whether the person may still change this chat's folder. An archived chat stays readable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersonalScopeAccess {
    Edit,
    ReadOnly,
}

#[derive(Debug, Clone)]
pub struct PersonalScope {
    pub thread: Thread,
    pub access: PersonalScopeAccess,
}

impl Store {
    /// The owner's own personal chat Task thread, including an archived chat (read only). Another
    /// account, a project thread, the legacy shared Task scope and a deleted chat all return `None`.
    pub fn personal_task_scope(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Option<PersonalScope>, String> {
        let connection = self.lock_connection()?;
        let found: Option<(Thread, bool)> = connection
            .query_row(
                &format!(
                    "SELECT thread.id,thread.repository_id,thread.title,thread.branch,thread.worktree_path,\
                     thread.last_active,thread.pinned,thread.created_at,thread.updated_at,thread.state,\
                     thread.archive_commit,thread.archived_at,thread.kind,\
                     EXISTS(SELECT 1 FROM conversations AS chat WHERE chat.thread_id=thread.id \
                       AND chat.user_id=thread.user_id AND chat.purpose='personal' \
                       AND chat.deleted_at IS NULL AND chat.archived_at IS NULL) \
                     FROM threads AS thread \
                     WHERE thread.id=?1 AND thread.user_id=?2 AND thread.kind='task' \
                       AND thread.repository_id IS NULL AND thread.branch='' \
                       AND thread.state='active' AND thread.deleted_at IS NULL \
                       AND {PERSONAL_TASK_THREAD_SQL}"
                ),
                params![thread_id, user_id],
                |row| Ok((thread_from_row(row)?, row.get(13)?)),
            )
            .optional()
            .map_err(db_error)?;
        Ok(found.map(|(thread, open)| PersonalScope {
            thread,
            access: if open {
                PersonalScopeAccess::Edit
            } else {
                PersonalScopeAccess::ReadOnly
            },
        }))
    }
}
