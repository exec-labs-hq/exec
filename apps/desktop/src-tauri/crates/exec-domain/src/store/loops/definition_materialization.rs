//! Durable root Loop records written before a definition becomes visible.

use std::path::Path;

use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use crate::exec::loops::{write_brief, LoopBrief};
use crate::loops::LoopSlug;

/// Write a Loop's durable brief before its SQLite transaction commits.
///
/// A Loop needs an active repository worktree because its root record belongs
/// in `.exec/loops`. Failing before commit prevents SQLite from exposing a
/// definition without its required durable record.
pub(super) fn materialize_loop_definition(
    transaction: &Transaction<'_>,
    user_id: &str,
    repository_id: &str,
    slug: &LoopSlug,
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
        return Err("Loop artifacts are unavailable.".to_string());
    };
    let root = Path::new(&worktree);
    write_brief(
        root,
        slug.as_str(),
        &LoopBrief {
            title: title.to_owned(),
            objective: objective.to_owned(),
        },
    )
    .map_err(|_| "Loop artifacts are unavailable.".to_string())
}
