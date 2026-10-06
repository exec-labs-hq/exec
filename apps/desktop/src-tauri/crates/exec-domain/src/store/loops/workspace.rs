//! The work tree of a pursuit: recorded once when a start makes it, and found
//! again by every later Run of the same pursuit.

use rusqlite::{params, OptionalExtension};

use super::super::thread_from_row;
use super::super::{db_error, Store};
use crate::store::Thread;

impl Store {
    /// The active work tree `thread_id`, only when it belongs to this Loop and person.
    ///
    /// A later Run of a pursuit reuses its work tree, so the Loop must own it.
    /// A thread the person made by hand, or another Loop's, is never reused.
    pub fn loop_workspace(
        &self,
        user_id: &str,
        thread_id: &str,
        loop_id: &str,
    ) -> Result<Option<Thread>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,
                        updated_at,state,archive_commit,archived_at,kind
                 FROM threads
                 WHERE id=?1 AND user_id=?2 AND loop_id=?3 AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id, loop_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    /// Record the work tree a start made, and mark it as the Loop's.
    ///
    /// The thread id is derived from the start's key, so a retry after a crash
    /// addresses the same row and follows a work tree that was rebuilt.
    pub fn record_loop_workspace(
        &self,
        user_id: &str,
        thread: &Thread,
        loop_id: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO threads(id,repository_id,user_id,title,pinned,last_active,created_at,
                                     updated_at,branch,worktree_path,state,kind,loop_id)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'active',?11,?12)
                 ON CONFLICT(id) DO UPDATE SET
                   title=excluded.title,last_active=excluded.last_active,updated_at=excluded.updated_at,
                   branch=excluded.branch,worktree_path=excluded.worktree_path,state='active',
                   archive_commit=NULL,archived_at=NULL,deleted_at=NULL,loop_id=excluded.loop_id
                 WHERE threads.user_id=excluded.user_id",
                params![
                    thread.id,
                    thread.repository_id,
                    user_id,
                    thread.title,
                    thread.pinned,
                    thread.last_active,
                    thread.created_at,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.kind.as_str(),
                    loop_id,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::pause_fixtures::fixture;
    use crate::store::{Thread, ThreadKind};

    fn thread(id: &str, path: &str) -> Thread {
        Thread {
            loop_info: None,
            id: id.into(),
            repository_id: Some("repo-1".into()),
            kind: ThreadKind::Repository,
            title: "Nightly - Oct 5, 07:00".into(),
            branch: id.into(),
            worktree_path: path.into(),
            last_active: 5,
            pinned: false,
            created_at: 5,
            updated_at: 5,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        }
    }

    #[test]
    fn a_recorded_work_tree_belongs_to_its_loop_and_nobody_else() {
        let store = fixture(Some("enabled"), None);
        store
            .record_loop_workspace("user-1", &thread("lab123", "/work/a"), "loop-1")
            .unwrap();
        assert_eq!(
            store
                .loop_workspace("user-1", "lab123", "loop-1")
                .unwrap()
                .unwrap()
                .worktree_path,
            "/work/a"
        );
        assert!(store
            .loop_workspace("user-1", "lab123", "loop-2")
            .unwrap()
            .is_none());
        assert!(store
            .loop_workspace("user-2", "lab123", "loop-1")
            .unwrap()
            .is_none());
        assert!(
            store
                .loop_workspace("user-1", "thread-1", "loop-1")
                .unwrap()
                .is_none(),
            "a hand-made thread is not the Loop's"
        );
    }

    #[test]
    fn recording_twice_is_one_row_that_follows_a_rebuilt_work_tree() {
        let store = fixture(Some("enabled"), None);
        store
            .record_loop_workspace("user-1", &thread("lab123", "/work/a"), "loop-1")
            .unwrap();
        store
            .record_loop_workspace("user-1", &thread("lab123", "/work/b"), "loop-1")
            .unwrap();
        let count: i64 = store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM threads WHERE id='lab123'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            store
                .loop_workspace("user-1", "lab123", "loop-1")
                .unwrap()
                .unwrap()
                .worktree_path,
            "/work/b"
        );
    }

    #[test]
    fn another_persons_thread_id_is_never_overwritten() {
        let store = fixture(Some("enabled"), None);
        store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','b@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-2','user-2','Other','local','/o','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('lab123','repo-2','user-2','Theirs',1,1,1,'x','/theirs');",
        ).unwrap();
        store
            .record_loop_workspace("user-1", &thread("lab123", "/work/a"), "loop-1")
            .unwrap();
        let path: String = store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT worktree_path FROM threads WHERE id='lab123'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(path, "/theirs");
    }
}
