use super::super::*;
use crate::store::loops::archive_repository_loops_in_transaction;

impl Store {
    pub fn load_workspace(&self, user_id: &str) -> Result<WorkspaceStore, String> {
        self.load_workspace_with_archives(user_id, false)
    }

    /// Settings can include durable archives without changing active workspace hydration.
    pub fn load_workspace_with_archives(
        &self,
        user_id: &str,
        include_archived: bool,
    ) -> Result<WorkspaceStore, String> {
        let connection = self.lock_connection()?;
        let _ = crate::store::conversations::heal_attached_placeholder_titles(&connection);
        let mut repositories_statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = repositories_statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut threads_statement = connection
            .prepare(
                "SELECT id,repository_id, \
                   CASE WHEN title=id OR title='' OR lower(title)='untitled' THEN \
                     COALESCE((SELECT conversation.title FROM conversations AS conversation \
                       WHERE conversation.thread_id=threads.id AND conversation.user_id=?1 \
                         AND conversation.deleted_at IS NULL AND conversation.title<>'' \
                         AND EXISTS(SELECT 1 FROM conversation_items AS item \
                           WHERE item.conversation_id=conversation.id AND item.user_id=?1 \
                             AND item.kind='user_message' AND item.deleted_at IS NULL) \
                       ORDER BY conversation.created_at,conversation.id LIMIT 1),title) \
                   ELSE title END, \
                   branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at,kind \
                 FROM threads WHERE user_id=?1 AND kind='repository' AND deleted_at IS NULL \
                   AND (state='active' OR (?2 AND state='archived')) ORDER BY last_active DESC",
            )
            .map_err(db_error)?;
        let mut threads = threads_statement
            .query_map(params![user_id, include_archived], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        for thread in &mut threads {
            super::workspace_loop_info::enrich(&connection, user_id, thread)?;
        }
        Ok(WorkspaceStore {
            version: 2,
            repositories,
            threads,
        })
    }

    /// Soft-delete a repository and every workspace/conversation it owns in one
    /// transaction so a deleted repository cannot reappear through stale threads.
    pub fn soft_delete_repository(&self, user_id: &str, repository_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let now_ms = chrono::Utc::now().timestamp_millis();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        archive_repository_loops_in_transaction(&transaction, user_id, repository_id, now_ms)?;
        let changed = transaction
            .execute(
                "UPDATE repositories SET deleted_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown repositories".into());
        }
        // Remove search documents while their external-content source rows are
        // still visible.  The timeline itself remains recoverable until an
        // explicit retention pass physically purges this tombstoned data.
        transaction
            .execute(
                "DELETE FROM conversation_search_fts WHERE rowid IN ( \
                   SELECT item.rowid FROM conversation_items AS item \
                   JOIN conversations AS conversation ON conversation.id=item.conversation_id \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE item.user_id=?1 AND thread.kind='repository' AND thread.repository_id=?2 \
                 )",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversation_items SET deleted_at=?1 \
                 WHERE user_id=?2 AND deleted_at IS NULL AND conversation_id IN ( \
                   SELECT conversation.id FROM conversations AS conversation \
                   JOIN threads AS thread ON thread.id=conversation.thread_id \
                   WHERE conversation.user_id=?2 AND thread.kind='repository' AND thread.repository_id=?3 \
                 )",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE threads SET deleted_at=?1,updated_at=?1 WHERE repository_id=?2 AND user_id=?3 AND kind='repository' AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversations SET deleted_at=?1,updated_at=?1 WHERE user_id=?2 AND deleted_at IS NULL AND thread_id IN (SELECT id FROM threads WHERE repository_id=?3 AND user_id=?2 AND kind='repository')",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }
}

#[cfg(test)]
mod tests {
    use crate::store::tests::store_with_conversation;

    #[test]
    fn legacy_tree_names_use_the_first_saved_task_but_preserve_explicit_titles() {
        let store = store_with_conversation();
        store.connection.lock().unwrap().execute_batch(
            "UPDATE threads SET title=id; \
             UPDATE conversations SET title='Fix project search performance'; \
             INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at) \
               VALUES('item-1','conversation-1','user-1',1,'user','user_message','human_provided',1);",
        ).unwrap();
        assert_eq!(
            store.load_workspace("user-1").unwrap().threads[0].title,
            "Fix project search performance"
        );
        store
            .connection
            .lock()
            .unwrap()
            .execute("UPDATE threads SET title='Chosen workspace name'", [])
            .unwrap();
        assert_eq!(
            store.load_workspace("user-1").unwrap().threads[0].title,
            "Chosen workspace name"
        );
        assert!(store
            .load_workspace("other-user")
            .unwrap()
            .threads
            .is_empty());
    }

    #[test]
    fn archive_listing_is_opt_in_owned_and_excludes_incomplete_or_deleted_trees() {
        let store = store_with_conversation();
        assert_eq!(store.load_workspace("user-1").unwrap().threads.len(), 1);
        store.mark_thread_archiving("user-1", "thread-1").unwrap();
        assert!(store
            .load_workspace_with_archives("user-1", true)
            .unwrap()
            .threads
            .is_empty());
        store
            .finish_thread_archive("user-1", "thread-1", "archive-1", 2)
            .unwrap();
        assert!(store.load_workspace("user-1").unwrap().threads.is_empty());
        let archives = store.load_workspace_with_archives("user-1", true).unwrap();
        assert_eq!(archives.threads.len(), 1);
        assert_eq!(
            archives.threads[0].archive_commit.as_deref(),
            Some("archive-1")
        );
        assert_eq!(archives.threads[0].archived_at, Some(2));
        assert!(store
            .load_workspace_with_archives("other-user", true)
            .unwrap()
            .threads
            .is_empty());
        store
            .soft_delete_repository("user-1", "repository-1")
            .unwrap();
        assert!(store
            .load_workspace_with_archives("user-1", true)
            .unwrap()
            .threads
            .is_empty());
    }
}
