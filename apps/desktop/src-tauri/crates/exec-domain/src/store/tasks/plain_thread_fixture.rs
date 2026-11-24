//! Test-only: a Task thread that holds no bot, for tests of folder, ownership and archive guards.
use rusqlite::params;

use super::super::{db_error, Store, Thread};

impl Store {
    pub(crate) fn insert_plain_task_thread(
        &self,
        user_id: &str,
        candidate: &Thread,
    ) -> Result<Thread, String> {
        {
            let connection = self.lock_connection()?;
            connection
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
                .map_err(db_error)?;
        }
        self.thread(user_id, &candidate.id)?
            .ok_or_else(|| "plain Task thread was not created".to_string())
    }
}
