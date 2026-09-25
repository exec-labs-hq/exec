use std::collections::BTreeMap;
use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};
use crate::exec::goal::materialize::{materialize_run, RunArtifactSeed};
use crate::exec::goal::planning::{existing as existing_planning, provision as provision_planning};
use crate::exec::goal::reseat::append_reseat_journal;
use crate::goal::{GoalSlug, RunPhase};

struct ArtifactLocation {
    worktree: PathBuf,
    seed: RunArtifactSeed,
}

struct PlanningLocation {
    worktree: PathBuf,
    slug: GoalSlug,
    run_id: String,
}

/// Native-resolved scope for one Plan-mode Run.
///
/// Neither value originates in the renderer or agent process. Callers use the
/// worktree only to publish the managed skill before the agent starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunPlanningArtifacts {
    pub worktree_path: String,
    pub directory: String,
}

fn parse_phase(value: &str) -> Result<RunPhase, String> {
    match value {
        "planning" => Ok(RunPhase::Planning),
        "preparing" => Ok(RunPhase::Preparing),
        "running" => Ok(RunPhase::Running),
        "needs_human" => Ok(RunPhase::NeedsHuman),
        "review" => Ok(RunPhase::Review),
        "settled" => Ok(RunPhase::Settled),
        _ => Err("Run artifact state is unavailable.".to_string()),
    }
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
                "SELECT thread.worktree_path,goal.slug,goal.key,goal.title,run.id,
                        run.attempt_no,run.brief_snapshot,run.phase
                 FROM runs AS run
                 JOIN goals AS goal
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
                    let slug: String = row.get(1)?;
                    let phase: String = row.get(7)?;
                    let slug = GoalSlug::parse(&slug).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            1,
                            rusqlite::types::Type::Text,
                            error.into(),
                        )
                    })?;
                    let phase = parse_phase(&phase).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            7,
                            rusqlite::types::Type::Text,
                            error.into(),
                        )
                    })?;
                    Ok(ArtifactLocation {
                        worktree: PathBuf::from(worktree),
                        seed: RunArtifactSeed {
                            slug,
                            goal_key: row.get(2)?,
                            run_id: row.get(4)?,
                            attempt_no: row.get(5)?,
                            title: row.get(3)?,
                            objective: row.get(6)?,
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

    /// Provision the Planning-mode documents for an existing control Run.
    ///
    /// The original request is accepted only as document content. SQLite still
    /// chooses the worktree, Goal slug, and Run id, so a renderer or agent can
    /// never redirect a planning artifact to another checkout.
    pub fn provision_run_planning(
        &self,
        user_id: &str,
        run_id: &str,
        request: &str,
    ) -> Result<RunPlanningArtifacts, String> {
        self.materialize_run_artifacts(user_id, run_id)?;
        let location = self.planning_location(user_id, run_id)?;
        provision_planning(
            &location.worktree,
            location.slug.as_str(),
            &location.run_id,
            request,
        )
        .map(|directory| RunPlanningArtifacts {
            worktree_path: location.worktree.to_string_lossy().into_owned(),
            directory: directory.to_string_lossy().into_owned(),
        })
        .map_err(|_| "Run planning artifacts are unavailable.".to_string())
    }

    /// Recover an already provisioned planning directory for session resume.
    /// A missing directory means this is an ordinary chat, not a reason to
    /// create planning files implicitly.
    pub fn run_planning_directory(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<RunPlanningArtifacts>, String> {
        let location = self.planning_location(user_id, run_id)?;
        existing_planning(&location.worktree, location.slug.as_str(), &location.run_id)
            .map(|directory| {
                directory.map(|path| RunPlanningArtifacts {
                    worktree_path: location.worktree.to_string_lossy().into_owned(),
                    directory: path.to_string_lossy().into_owned(),
                })
            })
            .map_err(|_| "Run planning artifacts are unavailable.".to_string())
    }

    /// Whether the active root Run for this conversation owns planning
    /// artifacts. Resume uses this to avoid silently restoring a Plan-mode
    /// chat without the native capability that carries its artifact path.
    pub fn conversation_has_run_planning(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<bool, String> {
        let run_id = self
            .lock_connection()?
            .query_row(
                "SELECT run.id
                 FROM runs AS run
                 WHERE run.user_id=?1 AND run.parent_conversation_id=?2
                   AND run.phase<>'settled'
                 ORDER BY run.created_at_ms DESC
                 LIMIT 1",
                params![user_id, conversation_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_error)?;
        match run_id {
            Some(run_id) => self
                .run_planning_directory(user_id, &run_id)
                .map(|artifacts| artifacts.is_some()),
            None => Ok(false),
        }
    }

    fn planning_location(&self, user_id: &str, run_id: &str) -> Result<PlanningLocation, String> {
        self.lock_connection()?
            .query_row(
                "SELECT thread.worktree_path,goal.slug,run.id
                 FROM runs AS run
                 JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                  AND thread.repository_id=run.repository_id AND thread.kind='repository'
                  AND thread.state='active' AND thread.deleted_at IS NULL
                 JOIN repositories AS repository ON repository.id=run.repository_id
                  AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
                 WHERE run.id=?1 AND run.user_id=?2 AND run.phase<>'settled'",
                params![run_id, user_id],
                |row| {
                    let slug: String = row.get(1)?;
                    let slug = GoalSlug::parse(&slug).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            1,
                            rusqlite::types::Type::Text,
                            error.into(),
                        )
                    })?;
                    Ok(PlanningLocation {
                        worktree: PathBuf::from(row.get::<_, String>(0)?),
                        slug,
                        run_id: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "Run planning artifacts are unavailable.".to_string())
    }

    /// Append the durable record after a successful parent replacement.
    ///
    /// The database resolves the worktree, Goal, and restart count before this
    /// filesystem effect. Callers therefore cannot choose an artifact path.
    pub fn append_reseat_run_journal(&self, user_id: &str, run_id: &str) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let location: Option<(PathBuf, GoalSlug, i64)> = connection
            .query_row(
                "SELECT thread.worktree_path,goal.slug,run.reseat_count
                 FROM runs AS run
                 JOIN goals AS goal ON goal.id=run.goal_id AND goal.user_id=run.user_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                  AND thread.repository_id=run.repository_id AND thread.kind='repository'
                  AND thread.state='active' AND thread.deleted_at IS NULL
                 JOIN repositories AS repository ON repository.id=run.repository_id
                  AND repository.user_id=run.user_id AND repository.deleted_at IS NULL
                 WHERE run.id=?1 AND run.user_id=?2 AND run.phase<>'settled'",
                params![run_id, user_id],
                |row| {
                    let slug: String = row.get(1)?;
                    let slug = GoalSlug::parse(&slug).map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            1,
                            rusqlite::types::Type::Text,
                            error.into(),
                        )
                    })?;
                    Ok((PathBuf::from(row.get::<_, String>(0)?), slug, row.get(2)?))
                },
            )
            .optional()
            .map_err(db_error)?;
        drop(connection);
        let Some((worktree, slug, reseat_count)) = location else {
            return Err("Run artifacts are unavailable.".to_string());
        };
        append_reseat_journal(&worktree, &slug, run_id, reseat_count)
            .map_err(|_| "Run artifacts are unavailable.".to_string())
    }
}
