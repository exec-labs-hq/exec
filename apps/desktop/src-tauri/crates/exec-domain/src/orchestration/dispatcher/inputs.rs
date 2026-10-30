//! The first pass: which rows can be considered at all, and what a dependent starts with.

use super::{Capacity, FailCode, QueuedRow, Snapshot, SwarmIsolation};
use crate::orchestration::report::ReportRef;

/// The most characters of one dependency's result a dependent receives.
pub const RESULT_EXCERPT_CHARS: usize = 2000;
/// The most characters of all dependency results a dependent receives together.
pub const TOTAL_RESULT_CHARS: usize = 8000;

/// What a settled dependency hands its dependents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DependencyInput {
    pub path: String,
    /// The first [`RESULT_EXCERPT_CHARS`] of the result, or all of it when it is shorter.
    pub result_text: String,
    /// Where the whole result is kept, when it was longer than that.
    pub report: Option<ReportRef>,
    pub worktree_path: Option<String>,
    pub result_commit_sha: Option<String>,
    pub artifacts: Vec<String>,
}

/// A dependency is done when its worker reported `ok`. A worker that failed,
/// stopped, or was removed has failed its dependents too.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DependencyState {
    Pending,
    Failed,
    Completed(DependencyInput),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dependency {
    pub path: String,
    pub state: DependencyState,
}

pub(super) enum Screen {
    Fail(FailCode),
    /// Paths of the dependencies still pending.
    Wait(Vec<String>),
    Ready(Vec<DependencyInput>),
}

/// Fail what can never run, hold what is waiting, and pass the rest on.
///
/// A wake is a warm worker already inside its worktree, so only capacity limits it.
pub(super) fn screen(row: &QueuedRow, snapshot: &Snapshot, capacity: &Capacity) -> Screen {
    if row.wake {
        return Screen::Ready(Vec::new());
    }
    if row.deadline_at_ms <= snapshot.now_ms {
        return Screen::Fail(FailCode::Expired);
    }
    if row.isolation == SwarmIsolation::Worktree {
        if !snapshot.rsi_swarm_enabled {
            return Screen::Fail(FailCode::RsiSwarmDisabled);
        }
        if row.caller_worktree_depth >= capacity.max_worktree_depth {
            return Screen::Fail(FailCode::NestedWorktreeNotAllowed);
        }
    }
    if row
        .dependencies
        .iter()
        .any(|dependency| dependency.state == DependencyState::Failed)
    {
        return Screen::Fail(FailCode::DependencyFailed);
    }
    let pending: Vec<String> = row
        .dependencies
        .iter()
        .filter(|dependency| dependency.state == DependencyState::Pending)
        .map(|dependency| dependency.path.clone())
        .collect();
    if !pending.is_empty() {
        return Screen::Wait(pending);
    }
    Screen::Ready(cut(&row.dependencies))
}

/// The completed dependencies' results, each cut to [`RESULT_EXCERPT_CHARS`] and
/// all together to [`TOTAL_RESULT_CHARS`], so a start never carries an unbounded prompt.
fn cut(dependencies: &[Dependency]) -> Vec<DependencyInput> {
    let mut left = TOTAL_RESULT_CHARS;
    dependencies
        .iter()
        .filter_map(|dependency| match &dependency.state {
            DependencyState::Completed(input) => Some(input),
            _ => None,
        })
        .map(|input| {
            let text: String = input
                .result_text
                .chars()
                .take(RESULT_EXCERPT_CHARS.min(left))
                .collect();
            left -= text.chars().count();
            DependencyInput {
                result_text: text,
                ..input.clone()
            }
        })
        .collect()
}
