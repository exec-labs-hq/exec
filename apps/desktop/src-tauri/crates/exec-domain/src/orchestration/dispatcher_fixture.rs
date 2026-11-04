//! Queued rows, snapshots, and decision readers for the dispatcher tests.

use std::collections::BTreeMap;

use super::dispatcher::{
    BlockReason, Capacity, Decision, Dependency, DependencyInput, DependencyState, FailCode,
    QueuedRow, Snapshot,
};
use super::types::SwarmIsolation;

pub(super) const NOW: i64 = 1_000;

pub(super) fn row(queue_id: &str, parent: &str) -> QueuedRow {
    QueuedRow {
        queue_id: queue_id.into(),
        path: format!("{parent}/{queue_id}"),
        parent_path: parent.into(),
        enqueued_at_ms: 0,
        deadline_at_ms: NOW + 1,
        isolation: SwarmIsolation::Shared,
        mutating: false,
        coordinator: false,
        wake: false,
        harness: "codex".into(),
        needs_session: false,
        caller_worktree_depth: 0,
        caller_worktree_key: "thread_1".into(),
        dependencies: vec![],
    }
}

pub(super) fn snapshot(rows: Vec<QueuedRow>) -> Snapshot {
    Snapshot {
        rows,
        lease_holders: BTreeMap::new(),
        active_children_by_parent: BTreeMap::new(),
        window_by_parent: BTreeMap::new(),
        active_rsi_by_parent: BTreeMap::new(),
        rsi_swarm_enabled: true,
        now_ms: NOW,
    }
}

pub(super) fn capacity() -> Capacity {
    Capacity {
        global_free: 16,
        session_free: 32,
        waiting_free: 64,
        per_parent_window: 8,
        max_rsi_worktrees_per_parent: 4,
        provider_free: BTreeMap::new(),
        max_worktree_depth: 1,
    }
}

pub(super) fn started(decisions: &[Decision]) -> Vec<&str> {
    decisions
        .iter()
        .filter_map(|d| match d {
            Decision::Start { queue_id, .. } => Some(queue_id.as_str()),
            _ => None,
        })
        .collect()
}

pub(super) fn blocked(decisions: &[Decision], id: &str) -> Option<(BlockReason, Vec<String>)> {
    decisions.iter().find_map(|d| match d {
        Decision::Block {
            queue_id,
            reason,
            waiting_on,
        } if queue_id == id => Some((*reason, waiting_on.clone())),
        _ => None,
    })
}

pub(super) fn failed(decisions: &[Decision], id: &str) -> Option<FailCode> {
    decisions.iter().find_map(|d| match d {
        Decision::Fail { queue_id, code } if queue_id == id => Some(*code),
        _ => None,
    })
}

pub(super) fn input(path: &str, text: &str) -> Dependency {
    Dependency {
        path: path.into(),
        state: DependencyState::Completed(DependencyInput {
            path: path.into(),
            result_text: text.into(),
            report: None,
            worktree_path: None,
            result_commit_sha: None,
            artifacts: vec![],
        }),
    }
}

pub(super) fn key_of<'a>(decisions: &'a [Decision], id: &str) -> Option<&'a str> {
    decisions.iter().find_map(|d| match d {
        Decision::Start {
            queue_id,
            worktree_key,
            ..
        } if queue_id == id => Some(worktree_key.as_str()),
        _ => None,
    })
}
