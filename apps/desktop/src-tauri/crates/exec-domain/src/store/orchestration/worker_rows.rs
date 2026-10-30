//! A worker and its first attempt, written when the dispatcher starts or fails a queued item.

use rusqlite::{params, Connection};

use super::dependency_inputs;
use crate::orchestration::delegation_policy::MAX_RSI_WORKTREES_PER_COHORT;
use crate::orchestration::dispatcher::DependencyInput;
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::orchestration::types::SwarmIsolation;
use crate::orchestration::worktree_swarm::port_offset;
use crate::store::db_error;

/// What a queued item becomes. The worker id is the queue id, so the worktree
/// it gets (`wt_<worker id>`) is the one the dispatcher already named.
pub(super) struct NewWorker<'a> {
    pub id: &'a str,
    pub run_id: &'a str,
    pub parent_worker_id: &'a str,
    pub name: &'a str,
    pub path: &'a str,
    pub title: &'a str,
    pub task: &'a str,
    pub role: &'a RoleSnapshot,
    pub role_snapshot_json: &'a str,
    pub item_key: Option<&'a str>,
    pub request_sha256: Option<&'a str>,
    pub base_commit_sha: Option<&'a str>,
    pub child_worktree_id: Option<&'a str>,
    pub port_offset: Option<i64>,
    pub dependency_inputs: &'a [DependencyInput],
    pub now_ms: i64,
}

/// How a worker row ends up: running soon, or never able to run.
pub(super) enum Fate<'a> {
    Starting,
    /// Failed before it ever started, with the code the attempt records.
    Failed(&'a str),
    /// Cancelled while still queued, with the code the attempt records.
    Stopped(&'a str),
}

impl Fate<'_> {
    /// The worker state and status, and the attempt's state and code, it ends in.
    fn ends(&self) -> Option<(&'static str, &str)> {
        match self {
            Self::Starting => None,
            Self::Failed(code) => Some(("failed", code)),
            Self::Stopped(code) => Some(("stopped", code)),
        }
    }
}

pub(super) fn insert(
    connection: &Connection,
    worker: &NewWorker<'_>,
    fate: &Fate<'_>,
) -> Result<(), String> {
    let state = fate.ends().map_or("starting", |(state, _)| state);
    let status = state;
    let (inputs_json, inputs_sha) = dependency_inputs::encode(worker.dependency_inputs);
    connection
        .execute(
            "INSERT INTO orchestration_workers(
               id, run_id, role_id, role_name, planner, mutation_capability, title, task, state,
               current_generation, created_at_ms, updated_at_ms, parent_worker_id, role,
               status_state, status_updated_at_ms, name, path, isolation, child_worktree_id,
               port_offset, base_commit_sha, role_source, role_snapshot_json, item_key,
               request_sha256, turn_phase, dependency_inputs_json, dependency_inputs_sha256,
               worktree_cleaned_at_ms
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10, ?11, ?12, ?13, ?10, ?14, ?15,
                      ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, 'running', ?24, ?25, ?26)",
            params![
                worker.id,
                worker.run_id,
                worker.role.role_id,
                worker.role.name,
                worker.role.planner,
                worker.role.mutation.as_str(),
                worker.title,
                worker.task,
                state,
                worker.now_ms,
                worker.parent_worker_id,
                if worker.role.can_delegate {
                    "orchestrator"
                } else {
                    "worker"
                },
                status,
                worker.name,
                worker.path,
                worker.role.isolation.as_str(),
                worker.child_worktree_id,
                worker.port_offset,
                worker.base_commit_sha,
                worker.role.source.as_str(),
                worker.role_snapshot_json,
                worker.item_key,
                worker.request_sha256,
                inputs_json,
                inputs_sha,
                // A worker that ended before it started never had a worktree to clean.
                (fate.ends().is_some() && worker.role.isolation == SwarmIsolation::Worktree)
                    .then_some(worker.now_ms),
            ],
        )
        .map_err(db_error)?;
    insert_attempt(connection, worker, fate)
}

fn insert_attempt(
    connection: &Connection,
    worker: &NewWorker<'_>,
    fate: &Fate<'_>,
) -> Result<(), String> {
    let candidate = worker
        .role
        .candidates
        .first()
        .ok_or("A role snapshot has no agent to run on.")?;
    if candidate.mode == "external" {
        return Err("An external coordinator cannot be launched as a child agent.".into());
    }
    let (state, failure_code, ended_at) = match fate.ends() {
        None => ("admitting", None, None),
        Some((state, code)) => (state, Some(code), Some(worker.now_ms)),
    };
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id, generation, candidate_position, interface_mode, harness_id, model_id,
               model_effort, state, failure_code, may_have_mutated, ended_at_ms
             ) VALUES(?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
            params![
                worker.id,
                candidate.position,
                candidate.mode,
                candidate.agent,
                candidate.model,
                candidate.effort,
                state,
                failure_code,
                ended_at,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

/// The first of the four port offsets no isolated worktree of this Run holds.
pub(super) fn free_port_offset(
    connection: &Connection,
    run_id: &str,
) -> Result<Option<i64>, String> {
    let taken: Vec<i64> = connection
        .prepare(
            "SELECT port_offset FROM orchestration_workers
             WHERE run_id = ?1 AND isolation = 'worktree' AND worktree_cleaned_at_ms IS NULL
               AND port_offset IS NOT NULL",
        )
        .map_err(db_error)?
        .query_map(params![run_id], |r| r.get(0))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    Ok((0..MAX_RSI_WORKTREES_PER_COHORT as u8)
        .filter_map(port_offset)
        .map(i64::from)
        .find(|offset| !taken.contains(offset)))
}

/// The worktree id an isolated worker gets.
pub(super) fn worktree_id_for(isolation: SwarmIsolation, worker_id: &str) -> Option<String> {
    (isolation == SwarmIsolation::Worktree)
        .then(|| crate::orchestration::dispatcher::child_worktree_key(worker_id))
}
