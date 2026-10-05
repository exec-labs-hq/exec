use std::collections::BTreeMap;
use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use crate::exec::runs::materialize::{materialize_run, RunArtifactSeed};
use crate::exec::runs::reseat::append_reseat_journal;
use crate::exec::runs::RecordBase;
use crate::goal::{title_from_objective, GoalSlug, RunPhase};

struct ArtifactLocation {
    worktree: PathBuf,
    seed: RunArtifactSeed,
}

impl Store {
    /// Materialize the disk record for one locally owned Run before work starts.
    ///
    /// The database resolves every identity and worktree path. Disk contents
    /// never select a Goal or Run, and a retry cannot rewrite immutable Run files.
    pub fn materialize_run_artifacts(&self, user_id: &str, run_id: &str) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let location = connection
            .query_row(
                "SELECT thread.worktree_path,goal.slug,goal.title,run.id,
                        run.attempt_no,run.brief_snapshot,run.phase
                 FROM runs AS run
                 LEFT JOIN goals AS goal
                   ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread
                   ON thread.id=run.thread_id AND thread.user_id=run.user_id
                  AND thread.repository_id=run.repository_id
                  AND thread.kind='repository' AND thread.state='active'
                  AND thread.deleted_at IS NULL
                 JOIN repositories AS repository
                   ON repository.id=run.repository_id AND repository.user_id=run.user_id
                  AND repository.deleted_at IS NULL
                 WHERE run.id=?1 AND run.user_id=?2",
                params![run_id, user_id],
                |row| {
                    let worktree: String = row.get(0)?;
                    let slug = row
                        .get::<_, Option<String>>(1)?
                        .map(|slug| {
                            GoalSlug::parse(&slug).map_err(|error| {
                                rusqlite::Error::FromSqlConversionFailure(
                                    1,
                                    rusqlite::types::Type::Text,
                                    error.into(),
                                )
                            })
                        })
                        .transpose()?;
                    let phase: String = row.get(6)?;
                    let phase = RunPhase::parse(&phase).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            6,
                            rusqlite::types::Type::Text,
                            error.into(),
                        )
                    })?;
                    let objective: String = row.get(5)?;
                    let title = match row.get::<_, Option<String>>(2)? {
                        Some(title) => title,
                        None => {
                            title_from_objective(&objective).unwrap_or_else(|| "Run".to_string())
                        }
                    };
                    Ok(ArtifactLocation {
                        worktree: PathBuf::from(worktree),
                        seed: RunArtifactSeed {
                            loop_slug: slug,
                            run_id: row.get(3)?,
                            attempt_no: row.get(4)?,
                            title,
                            objective,
                            phase,
                            task_workers: BTreeMap::new(),
                        },
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "Run artifacts are unavailable.".to_string())?;
        let mut workers = connection
            .prepare(
                "SELECT id,state FROM orchestration_workers
                 WHERE run_id=?1 ORDER BY id",
            )
            .map_err(db_error)?;
        let task_workers = workers
            .query_map([run_id], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)))
            .map_err(db_error)?
            .collect::<Result<BTreeMap<String, String>, _>>()
            .map_err(db_error)?;
        drop(workers);
        drop(connection);

        let mut seed = location.seed;
        seed.task_workers = task_workers;
        materialize_run(&location.worktree, &seed)
            .map_err(|_| "Run artifacts are unavailable.".to_string())
    }

    /// Append the durable record after a successful parent replacement.
    ///
    /// The database resolves the worktree, Goal, and restart count before this
    /// filesystem effect. Callers therefore cannot choose an artifact path.
    pub fn append_reseat_run_journal(&self, user_id: &str, run_id: &str) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let location: Option<(PathBuf, Option<GoalSlug>, i64)> = connection
            .query_row(
                "SELECT thread.worktree_path,goal.slug,run.reseat_count
                 FROM runs AS run
                 LEFT JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                  AND thread.repository_id=run.repository_id AND thread.kind='repository'
                  AND thread.state='active' AND thread.deleted_at IS NULL
                 JOIN repositories AS repository ON repository.id=run.repository_id
                  AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
                 WHERE run.id=?1 AND run.user_id=?2 AND run.phase<>'settled'",
                params![run_id, user_id],
                |row| {
                    let slug = row
                        .get::<_, Option<String>>(1)?
                        .map(|slug| {
                            GoalSlug::parse(&slug).map_err(|error| {
                                rusqlite::Error::FromSqlConversionFailure(
                                    1,
                                    rusqlite::types::Type::Text,
                                    error.into(),
                                )
                            })
                        })
                        .transpose()?;
                    Ok((PathBuf::from(row.get::<_, String>(0)?), slug, row.get(2)?))
                },
            )
            .optional()
            .map_err(db_error)?;
        drop(connection);
        let Some((worktree, slug, reseat_count)) = location else {
            return Err("Run artifacts are unavailable.".to_string());
        };
        let base = slug.as_ref().map_or(RecordBase::Standalone, |slug| {
            RecordBase::Loop(slug.as_str())
        });
        append_reseat_journal(&worktree, base, run_id, reseat_count)
            .map_err(|_| "Run artifacts are unavailable.".to_string())
    }
}
