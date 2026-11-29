//! Launch pass (`O3.1`, `O3.2`, `OR.5`, `OR.6`, `OR.16`): provisions RSI worktrees (`T4b`),
//! builds opening briefs from frozen `role_snapshot_json`, and launches `admitting` attempts.

use std::path::Path;

use exec_domain::orchestration::brief::{
    assemble_opening_message, BriefIdentity, BriefKind, IsolationMode, MutationMode,
    OpeningSections, RoleProvenance,
};
use exec_domain::orchestration::role_snapshot::{RoleSnapshot, RoleSource, SnapshotCandidate};
use exec_domain::orchestration::service::{Ending, OrchestrationService};
use exec_domain::store::orchestration::MutationCapability;
use exec_domain::store::Store;

use super::executor_select::{launch_attempt, LaunchOutcome, SwarmExecutors};
#[path = "launch_worktree.rs"]
mod worktree;
use super::executor_terminal::terminal_supports_tools;
use worktree::maybe_seed_worktree;

/// Whether the worker may change files: what its role snapshot says, else what the attempt recorded.
/// The opening brief and the launch both read it here, so they cannot disagree.
pub(super) fn worker_mutates(attempt: &AdmittingAttempt, snapshot: Option<&RoleSnapshot>) -> bool {
    match snapshot.map(|s| s.mutation) {
        Some(MutationCapability::Mutating) => true,
        Some(MutationCapability::ReadOnly) => false,
        None => attempt.mutation_capability == "mutating",
    }
}

/// Facts read from SQLite for an `admitting` attempt ready to launch or bind.
#[derive(Debug, Clone)]
pub struct AdmittingAttempt {
    pub user_id: String,
    pub thread_id: String,
    pub run_id: String,
    pub worker_id: String,
    pub generation: i64,
    pub path: String,
    pub parent_path: String,
    pub role_name: String,
    pub title: String,
    pub task: String,
    pub can_delegate: bool,
    pub mutation_capability: String,
    pub isolation: String,
    pub sandbox_per_run: bool,
    pub base_commit_sha: Option<String>,
    pub child_worktree_path: Option<String>,
    pub port_offset: Option<u16>,
    pub dependency_inputs_json: String,
    pub candidate_position: i64,
    pub interface_mode: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
    pub role_snapshot_json: String,
    pub child_conversation_id: Option<String>,
    pub holds_lease: bool,
}

/// Extract ordered candidates from `role_snapshot_json`, falling back to the
/// attempt's own columns when a test fixture uses `{}`.
pub fn snapshot_candidates(
    attempt: &AdmittingAttempt,
) -> (Option<RoleSnapshot>, Vec<SnapshotCandidate>) {
    if let Ok(snap) = RoleSnapshot::from_json(&attempt.role_snapshot_json) {
        if !snap.candidates.is_empty() {
            let mut list: Vec<SnapshotCandidate> = snap
                .candidates
                .iter()
                .filter(|c| c.position >= attempt.candidate_position)
                .cloned()
                .collect();
            if list.is_empty() {
                list = snap.candidates.clone();
            }
            list.sort_by_key(|c| c.position);
            return (Some(snap), list);
        }
    }
    let fallback = SnapshotCandidate {
        position: attempt.candidate_position,
        mode: attempt.interface_mode.clone(),
        agent: attempt.harness_id.clone(),
        model: attempt.model_id.clone(),
        effort: attempt.model_effort.clone(),
    };
    (None, vec![fallback])
}

/// Build the complete opening message for `candidate` using the frozen snapshot.
pub fn build_opening_for_candidate(
    attempt: &AdmittingAttempt,
    snapshot: Option<&RoleSnapshot>,
    candidate: &SnapshotCandidate,
) -> String {
    let kind = if candidate.mode == "terminal" {
        if terminal_supports_tools(&candidate.agent) {
            BriefKind::TerminalTools
        } else {
            BriefKind::TerminalObserved
        }
    } else {
        BriefKind::Managed
    };
    let provenance = match snapshot.map(|s| s.source) {
        Some(RoleSource::Builtin) => RoleProvenance::Builtin,
        Some(RoleSource::Settings) => RoleProvenance::Settings,
        Some(RoleSource::Adhoc) | None => RoleProvenance::Adhoc,
    };
    let mutation = if worker_mutates(attempt, snapshot) {
        MutationMode::Mutating
    } else {
        MutationMode::ReadOnly
    };
    let isolation = if attempt.isolation == "worktree" {
        IsolationMode::Worktree
    } else {
        IsolationMode::Shared
    };
    let sections = OpeningSections {
        identity: BriefIdentity {
            path: &attempt.path,
            role_name: snapshot
                .map(|s| s.name.as_str())
                .unwrap_or(&attempt.role_name),
            parent_path: &attempt.parent_path,
            can_delegate: snapshot
                .map(|s| s.can_delegate)
                .unwrap_or(attempt.can_delegate),
            mutation,
            isolation,
            holds_lease: attempt.holds_lease,
            port_offset: attempt.port_offset,
        },
        kind,
        provenance,
        role_instructions: snapshot.map(|s| s.instructions.as_str()).unwrap_or(""),
        role_skill_body: snapshot.and_then(|s| s.skill_body.as_deref()),
        dependency_inputs_json: Some(attempt.dependency_inputs_json.as_str()),
        task: &attempt.task,
    };
    assemble_opening_message(&sections)
}

/// Run the launch pass over all `admitting` attempts.
pub fn pass(
    store: &Store,
    service: &OrchestrationService,
    executors: &SwarmExecutors,
    worktrees_root: Option<&Path>,
    now_ms: i64,
) -> Result<u32, String> {
    let attempts = list_admitting_attempts(store)?;
    let mut launched = 0u32;
    for mut attempt in attempts {
        if attempt.isolation == "worktree"
            && attempt.child_worktree_path.is_none()
            && !attempt.sandbox_per_run
        {
            if let Err(code) = maybe_seed_worktree(store, worktrees_root, &mut attempt) {
                let _ = service.finalize(
                    &attempt.worker_id,
                    attempt.generation,
                    Ending::Failed(code),
                    now_ms,
                );
                continue;
            }
        }
        match launch_attempt(store, executors, &attempt, now_ms)? {
            LaunchOutcome::ManagedPrepared { .. } => {
                launched = launched.saturating_add(1);
            }
            LaunchOutcome::TerminalRunning { .. } => {
                launched = launched.saturating_add(1);
                // A managed worker is announced once its prompt is delivered. A terminal one is
                // running as soon as it spawns, and nothing else would tell the Console.
                service.announce_change(&attempt.run_id);
            }
            LaunchOutcome::DeferredByBreaker => break,
            LaunchOutcome::TerminalStopping => {
                // The process ran. Settlement retains its lease until PTY teardown is confirmed.
            }
            LaunchOutcome::Failed { code } => {
                let _ = service.finalize(
                    &attempt.worker_id,
                    attempt.generation,
                    Ending::Failed(code),
                    now_ms,
                );
            }
        }
    }
    Ok(launched)
}

/// Query all `admitting` attempts in deterministic order.
pub fn list_admitting_attempts(store: &Store) -> Result<Vec<AdmittingAttempt>, String> {
    let guard = store.lock_connection()?;
    let mut stmt = guard
        .prepare(
            "SELECT run.user_id, run.thread_id, w.run_id, w.id, a.generation,
                    COALESCE(w.path, '/root'), COALESCE(pw.path, '/root'),
                    w.role_name, w.title, w.task, w.planner <> 0,
                    w.mutation_capability, w.isolation, w.base_commit_sha,
                    COALESCE(w.child_worktree_path,
                      (SELECT ancestor.child_worktree_path FROM orchestration_workers AS ancestor
                        WHERE ancestor.run_id = w.run_id AND ancestor.isolation = 'worktree'
                          AND ancestor.child_worktree_path IS NOT NULL
                          AND substr(w.path, 1, length(ancestor.path) + 1) = ancestor.path || '/'
                        ORDER BY length(ancestor.path) DESC LIMIT 1)),
                    w.port_offset, w.dependency_inputs_json,
                    a.candidate_position, a.interface_mode, a.harness_id,
                    a.model_id, a.model_effort, w.role_snapshot_json,
                    a.child_conversation_id,
                    EXISTS(
                        SELECT 1 FROM worktree_write_leases AS l
                         WHERE l.holder_worker_id = w.id
                           AND l.holder_generation = a.generation
                    ),
                    run.isolation_mode = 'sandbox_per_run'
               FROM orchestration_worker_attempts AS a
               JOIN orchestration_workers AS w
                 ON w.id = a.worker_id AND w.current_generation = a.generation
               JOIN runs AS run ON run.id = w.run_id
               LEFT JOIN orchestration_workers AS pw ON pw.id = w.parent_worker_id
              WHERE a.state = 'admitting'
                AND w.parent_worker_id IS NOT NULL
              ORDER BY a.started_at_ms ASC, w.created_at_ms ASC, w.id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(AdmittingAttempt {
                user_id: row.get(0)?,
                thread_id: row.get(1)?,
                run_id: row.get(2)?,
                worker_id: row.get(3)?,
                generation: row.get(4)?,
                path: row.get(5)?,
                parent_path: row.get(6)?,
                role_name: row.get(7)?,
                title: row.get(8)?,
                task: row.get(9)?,
                can_delegate: row.get(10)?,
                mutation_capability: row.get(11)?,
                isolation: row.get(12)?,
                base_commit_sha: row.get(13)?,
                child_worktree_path: row.get(14)?,
                port_offset: row.get(15)?,
                dependency_inputs_json: row.get(16)?,
                candidate_position: row.get(17)?,
                interface_mode: row.get(18)?,
                harness_id: row.get(19)?,
                model_id: row.get(20)?,
                model_effort: row.get(21)?,
                role_snapshot_json: row.get(22)?,
                child_conversation_id: row.get(23)?,
                holds_lease: row.get(24)?,
                sandbox_per_run: row.get(25)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
