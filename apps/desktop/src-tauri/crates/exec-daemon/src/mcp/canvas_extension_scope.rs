//! Admission for Canvas drawing and private draft extensions in managed project and Bot conversations.
use exec_domain::store::{tasks::PersonalScopeAccess, Store};
use exec_mcp_hub::ConversationScope;

pub(super) fn permits(store: &Store, scope: &ConversationScope, writes: bool) -> bool {
    checked(store, scope, writes).unwrap_or(false)
}

fn checked(store: &Store, scope: &ConversationScope, writes: bool) -> Option<bool> {
    if store
        .orchestration_isolated_workspace(&scope.user_id, &scope.conversation_id)
        .ok()?
        .is_some()
    {
        return Some(false);
    }
    if writes {
        // Tool writes happen in Studio outside the harness filesystem policy. Root workers
        // are bookkeeping for the person's own conversation and are deliberately excluded.
        let connection = store.lock_connection().ok()?;
        let read_only: bool = connection
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM orchestration_worker_attempts a
                   JOIN orchestration_workers w ON w.id=a.worker_id
                   JOIN runs r ON r.id=w.run_id
                   WHERE a.child_conversation_id=?1 AND w.parent_worker_id IS NOT NULL
                     AND r.user_id=?2 AND r.thread_id=?3 AND w.mutation_capability='read_only'
                 )",
                [&scope.conversation_id, &scope.user_id, &scope.thread_id],
                |row| row.get(0),
            )
            .ok()?;
        if read_only {
            return Some(false);
        }
    }
    if store
        .active_repository_thread(&scope.user_id, &scope.thread_id)
        .ok()?
        .is_some()
    {
        return Some(true);
    }
    store
        .personal_task_scope(&scope.user_id, &scope.thread_id)
        .ok()
        .map(|scope| scope.is_some_and(|scope| scope.access == PersonalScopeAccess::Edit))
}
