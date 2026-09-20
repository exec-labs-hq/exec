//! Durable root Goal records written before a definition becomes visible.

use std::path::Path;

use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use crate::exec::goal::identity::write_goal_identity;
use crate::exec::goal::{write_brief, GoalBrief};
use crate::goal::GoalSlug;

/// Write a Goal's durable identity before its SQLite transaction commits.
///
/// A Goal needs an active repository worktree because its root record belongs
/// in `.exec/goals`. Failing before commit prevents SQLite from exposing a
/// definition without its required durable record.
pub(super) fn materialize_goal_definition(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    slug: &GoalSlug,
    key: &str,
    title: &str,
    objective: &str,
) -> Result<(), String> {
    let worktree: Option<String> = transaction
        .query_row(
            "SELECT thread.worktree_path
             FROM threads AS thread
             JOIN repositories AS repository
               ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
              AND repository.deleted_at IS NULL
             WHERE thread.user_id=?1 AND thread.repository_id=?2
               AND thread.kind='repository' AND thread.state='active'
               AND thread.deleted_at IS NULL
             ORDER BY thread.last_active DESC,thread.id ASC LIMIT 1",
            params![user_id, repository_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(worktree) = worktree else {
        return Err("Goal artifacts are unavailable.".to_string());
    };
    let root = Path::new(&worktree);
    write_goal_identity(root, slug.as_str(), key)
        .and_then(|()| {
            write_brief(
                root,
                slug.as_str(),
                &GoalBrief {
                    title: title.to_owned(),
                    objective: objective.to_owned(),
                },
            )
        })
        .map_err(|_| "Goal artifacts are unavailable.".to_string())
}
