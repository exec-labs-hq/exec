//! The second pass: start ready rows in priority order while capacity lasts.

use std::collections::BTreeMap;

use super::inputs::DependencyInput;
use super::{
    child_worktree_key, BlockReason, Capacity, Decision, QueuedRow, Snapshot, SwarmIsolation,
};
use crate::orchestration::address::AgentPath;
use crate::orchestration::delegation_policy::MAX_DELEGATION_DEPTH;

/// Capacity as it shrinks while rows start, so one call never overcommits.
struct Remaining {
    global: u32,
    waiting: u32,
    window: u32,
    window_by_parent: BTreeMap<String, u32>,
    rsi_max: usize,
    session: u32,
    provider: BTreeMap<String, u32>,
    children: BTreeMap<String, u32>,
    rsi: BTreeMap<String, Vec<String>>,
    leases: BTreeMap<String, String>,
}

enum Admit {
    Start(String),
    Block(BlockReason, Vec<String>),
    /// No room right now. The row stays queued and nothing is recorded.
    Wait,
}

pub(super) fn start_in_order(
    snapshot: &Snapshot,
    capacity: &Capacity,
    ready: Vec<(&QueuedRow, Vec<DependencyInput>)>,
) -> Vec<Decision> {
    let mut remaining = Remaining {
        global: capacity.global_free,
        waiting: capacity.waiting_free,
        window: capacity.per_parent_window,
        window_by_parent: snapshot.window_by_parent.clone(),
        rsi_max: capacity.max_rsi_worktrees_per_parent as usize,
        session: capacity.session_free,
        provider: capacity.provider_free.clone(),
        children: snapshot.active_children_by_parent.clone(),
        rsi: snapshot.active_rsi_by_parent.clone(),
        leases: snapshot.lease_holders.clone(),
    };
    fair_order(ready)
        .into_iter()
        .filter_map(|(row, dependency_inputs)| {
            let queue_id = row.queue_id.clone();
            match remaining.admit(row) {
                Admit::Start(worktree_key) => Some(Decision::Start {
                    queue_id,
                    isolation: row.isolation,
                    worktree_key,
                    dependency_inputs,
                }),
                Admit::Block(reason, waiting_on) => Some(Decision::Block {
                    queue_id,
                    waiting_on,
                    reason,
                }),
                Admit::Wait => None,
            }
        })
        .collect()
}

/// One row per parent per round, oldest first, so a parent with many rows cannot
/// starve another. Then wakes, leaves, and coordinators, keeping that order inside each.
fn fair_order(
    ready: Vec<(&QueuedRow, Vec<DependencyInput>)>,
) -> Vec<(&QueuedRow, Vec<DependencyInput>)> {
    let mut by_parent: BTreeMap<&str, Vec<(&QueuedRow, Vec<DependencyInput>)>> = BTreeMap::new();
    for entry in ready {
        by_parent
            .entry(&entry.0.parent_path)
            .or_default()
            .push(entry);
    }
    let mut queues: Vec<_> = by_parent
        .into_values()
        .map(|mut rows| {
            rows.sort_by(|a, b| {
                (a.0.enqueued_at_ms, &a.0.queue_id).cmp(&(b.0.enqueued_at_ms, &b.0.queue_id))
            });
            rows.into_iter()
        })
        .collect();
    let mut ordered = Vec::new();
    loop {
        let before = ordered.len();
        ordered.extend(queues.iter_mut().filter_map(Iterator::next));
        if ordered.len() == before {
            break;
        }
    }
    ordered.sort_by_key(|(row, _)| match (row.wake, row.coordinator) {
        (true, _) => 0,
        (false, false) => 1,
        (false, true) => 2,
    });
    ordered
}

/// Host sessions that must be free before `row` may start.
///
/// A new managed coordinator holds its session while its own children queue, so
/// 32 of them could fill the Host with no room left for any leaf to ever exist.
/// It therefore starts only if the whole chain it may still delegate through can
/// attach: itself plus one session per remaining depth (`MAX_DELEGATION_DEPTH`
/// minus its depth), so a depth-1 coordinator needs 4 and a depth-4 one needs 1.
/// Leaves and wakes need exactly one.
fn session_need(row: &QueuedRow) -> u32 {
    if !(row.coordinator && !row.wake) {
        return 1;
    }
    let Ok(path) = AgentPath::parse(&row.path) else {
        return u32::MAX;
    };
    let depth = path.depth();
    1 + u32::try_from((MAX_DELEGATION_DEPTH - depth).max(0)).unwrap_or(0)
}

impl Remaining {
    fn admit(&mut self, row: &QueuedRow) -> Admit {
        let key = if row.wake {
            row.caller_worktree_key.clone()
        } else {
            match self.place(row) {
                Ok(key) => key,
                Err(block) => return block,
            }
        };
        let spots = if row.coordinator && !row.wake { 2 } else { 1 };
        let has_room = self.global >= spots
            && (!row.coordinator || row.wake || self.waiting > 0)
            && (!row.needs_session || self.session >= session_need(row))
            && self.provider.get(&row.harness).is_none_or(|free| *free > 0);
        if !has_room {
            return Admit::Wait;
        }
        self.global -= 1;
        if row.needs_session {
            self.session -= 1;
        }
        if let Some(free) = self.provider.get_mut(&row.harness) {
            *free -= 1;
        }
        if !row.wake {
            *self.children.entry(row.parent_path.clone()).or_default() += 1;
            match row.isolation {
                SwarmIsolation::Worktree => {
                    self.rsi
                        .entry(row.parent_path.clone())
                        .or_default()
                        .push(row.path.clone());
                }
                SwarmIsolation::Shared if row.mutating => {
                    self.leases.insert(key.clone(), row.path.clone());
                }
                SwarmIsolation::Shared => {}
            }
        }
        Admit::Start(key)
    }

    /// The worktree a new row would work in, or why it cannot yet.
    fn place(&self, row: &QueuedRow) -> Result<String, Admit> {
        let window = self
            .window_by_parent
            .get(&row.parent_path)
            .copied()
            .unwrap_or(self.window);
        if self.children.get(&row.parent_path).copied().unwrap_or(0) >= window {
            return Err(Admit::Block(BlockReason::ParentWindowFull, Vec::new()));
        }
        match row.isolation {
            SwarmIsolation::Worktree => {
                let live = self
                    .rsi
                    .get(&row.parent_path)
                    .map_or(&[][..], Vec::as_slice);
                if live.len() >= self.rsi_max {
                    return Err(Admit::Block(BlockReason::RsiWindowFull, live.to_vec()));
                }
                Ok(child_worktree_key(&row.queue_id))
            }
            SwarmIsolation::Shared => {
                let key = &row.caller_worktree_key;
                match self.leases.get(key) {
                    Some(holder) if row.mutating => {
                        Err(Admit::Block(BlockReason::WriterBusy, vec![holder.clone()]))
                    }
                    _ => Ok(key.clone()),
                }
            }
        }
    }
}
