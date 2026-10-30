//! What a queued item's dependencies have become.
//!
//! A dependency is a sibling named in `dependsOn`. It is done when it reported
//! `ok`, failed when it ended any other way, and pending until it exists and ends.

use rusqlite::{params, Connection, OptionalExtension};

use super::reports::report_head;
use crate::orchestration::dispatcher::{
    Dependency, DependencyInput, DependencyState, RESULT_EXCERPT_CHARS,
};
use crate::store::db_error;

pub(super) fn dependencies(
    connection: &Connection,
    parent_id: &str,
    names: &[String],
) -> Result<Vec<Dependency>, String> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let parent_path: String = connection
        .query_row(
            "SELECT path FROM orchestration_workers WHERE id = ?1",
            params![parent_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    names
        .iter()
        .map(|name| dependency(connection, parent_id, &parent_path, name))
        .collect()
}

struct Sibling {
    id: String,
    path: String,
    state: String,
    worktree_path: Option<String>,
    result_commit_sha: Option<String>,
}

fn dependency(
    connection: &Connection,
    parent_id: &str,
    parent_path: &str,
    name: &str,
) -> Result<Dependency, String> {
    let sibling = connection
        .query_row(
            "SELECT id, path, state, child_worktree_path, result_commit_sha
             FROM orchestration_workers WHERE parent_worker_id = ?1 AND name = ?2",
            params![parent_id, name],
            |r| {
                Ok(Sibling {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    state: r.get(2)?,
                    worktree_path: r.get(3)?,
                    result_commit_sha: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(db_error)?;
    let Some(sibling) = sibling else {
        // Still queued: it has no worker row yet.
        return Ok(Dependency {
            path: format!("{parent_path}/{name}"),
            state: DependencyState::Pending,
        });
    };
    let state = match sibling.state.as_str() {
        "completed" => DependencyState::Completed(result_input(connection, &sibling)?),
        "failed" | "stopped" => DependencyState::Failed,
        _ => DependencyState::Pending,
    };
    Ok(Dependency {
        path: sibling.path,
        state,
    })
}

/// The newest result the dependency sent: its words and artifact references.
///
/// A result kept whole as a report is passed on as the report's first part and where the rest is,
/// so a dependent is told what it was not given instead of being given less without a word.
fn result_input(connection: &Connection, sibling: &Sibling) -> Result<DependencyInput, String> {
    let result: Option<(String, String, Option<String>)> = connection
        .query_row(
            "SELECT text, artifacts_json, report_id FROM orchestration_messages
             WHERE from_worker_id = ?1 AND kind = 'result' ORDER BY run_seq DESC LIMIT 1",
            params![sibling.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    let (mut text, artifacts, report_id) = result.unwrap_or_default();
    let mut report = None;
    if let Some(id) = report_id {
        // The report is the result; the message only carries its first part and a pointer.
        if let Some((found, head)) = report_head(connection, &id, RESULT_EXCERPT_CHARS)? {
            text = head;
            report = Some(found);
        }
    }
    Ok(DependencyInput {
        path: sibling.path.clone(),
        result_text: text,
        report,
        worktree_path: sibling.worktree_path.clone(),
        result_commit_sha: sibling.result_commit_sha.clone(),
        artifacts: serde_json::from_str(&artifacts).unwrap_or_default(),
    })
}
