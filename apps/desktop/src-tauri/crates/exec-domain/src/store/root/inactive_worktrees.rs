use rusqlite::named_params;

use super::super::{db_error, thread_from_row, Store, Thread};

const MAX_CANDIDATES: i64 = 64;

// Shared by selection and claim so every durable veto is rechecked in the
// same statement that changes state. Native admission and Git validation are
// separate and remain the caller's responsibility.
const ELIGIBLE: &str = "
    candidate.user_id = :user_id AND candidate.kind = 'repository'
    AND candidate.state = 'active' AND candidate.deleted_at IS NULL
    AND candidate.archived_at IS NULL AND candidate.archive_commit IS NULL
    AND candidate.pinned = 0 AND candidate.loop_id IS NULL
    AND candidate.worktree_path <> '' AND candidate.branch <> ''
    AND max(candidate.last_active, candidate.created_at, candidate.updated_at) <= :cutoff
    AND EXISTS (
        SELECT 1 FROM repositories AS repository
        WHERE repository.id = candidate.repository_id
          AND repository.user_id = candidate.user_id AND repository.deleted_at IS NULL
    )
    AND NOT EXISTS (
        SELECT 1 FROM threads AS other
        WHERE other.worktree_path = candidate.worktree_path AND other.id <> candidate.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM repositories AS checkout WHERE checkout.path = candidate.worktree_path
    )
    AND NOT EXISTS (
        SELECT 1 FROM repository_user_navigation AS navigation
        WHERE navigation.user_id = candidate.user_id AND navigation.repository_id = candidate.repository_id
          AND navigation.last_user_thread_id = candidate.id
    )
    AND NOT EXISTS (
        SELECT 1 FROM runs AS run
        WHERE run.user_id = candidate.user_id AND run.thread_id = candidate.id
          AND (run.phase <> 'settled' OR run.loop_id IS NOT NULL)
    )
    AND NOT EXISTS (
        SELECT 1 FROM agent_start_requests AS start
        WHERE start.user_id = candidate.user_id AND start.thread_id = candidate.id
          AND start.closed_at_ms IS NULL AND start.state <> 'failed'
    )
    AND NOT EXISTS (
        SELECT 1 FROM worktree_write_leases AS lease WHERE lease.worktree_key = candidate.id
          AND (lease.expires_at_ms IS NULL OR lease.expires_at_ms > :now_ms)
    )";

impl Store {
    /// Page through this account's potentially idle worktrees using thread ID
    /// as a stable cursor. The timestamp cutoff is inclusive and in seconds.
    pub fn inactive_worktree_candidates(
        &self,
        user_id: &str,
        cutoff_seconds: i64,
        after_thread_id: &str,
        limit: i64,
    ) -> Result<Vec<Thread>, String> {
        let limit = limit.clamp(0, MAX_CANDIDATES);
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT candidate.id, candidate.repository_id, candidate.title, candidate.branch,
                       candidate.worktree_path, candidate.last_active, candidate.pinned,
                       candidate.created_at, candidate.updated_at, candidate.state,
                       candidate.archive_commit, candidate.archived_at, candidate.kind
                 FROM threads AS candidate
                 WHERE candidate.id > :after_thread_id AND {ELIGIBLE}
                 ORDER BY candidate.id LIMIT :limit"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                named_params! {
                    ":user_id": user_id,
                    ":cutoff": cutoff_seconds,
                    ":now_ms": chrono::Utc::now().timestamp_millis(),
                    ":after_thread_id": after_thread_id,
                    ":limit": limit,
                },
                thread_from_row,
            )
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// Claim only the same still-idle checkout selected for inspection. Call
    /// while holding exclusive native admission until the archive settles.
    pub fn claim_inactive_worktree_archive(
        &self,
        user_id: &str,
        thread: &Thread,
        cutoff_seconds: i64,
    ) -> Result<bool, String> {
        let now = chrono::Utc::now();
        let changed = self
            .lock_connection()?
            .execute(
                &format!(
                    "UPDATE threads AS candidate SET state = 'archiving', updated_at = :now_seconds
                     WHERE candidate.id = :id AND candidate.repository_id = :repository_id
                       AND candidate.worktree_path = :path AND candidate.branch = :branch
                       AND candidate.created_at = :created_at AND candidate.updated_at = :updated_at
                       AND candidate.last_active = :last_active AND {ELIGIBLE}"
                ),
                named_params! {
                    ":user_id": user_id,
                    ":cutoff": cutoff_seconds,
                    ":now_ms": now.timestamp_millis(),
                    ":now_seconds": now.timestamp(),
                    ":id": thread.id,
                    ":repository_id": thread.repository_id,
                    ":path": thread.worktree_path,
                    ":branch": thread.branch,
                    ":created_at": thread.created_at,
                    ":updated_at": thread.updated_at,
                    ":last_active": thread.last_active,
                },
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }
}
