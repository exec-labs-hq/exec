//! The read-only half of a delegate call: who is calling, what each item is,
//! which items an earlier call already created, and whether the call is allowed.
//!
//! The service runs this first so that a repeat of a call returns its receipts
//! without a role lookup, and so every refusal that needs no role comes before
//! one that does. The admission transaction runs the same checks again under
//! the write lock, so nothing here is trusted after the lock is taken.

use std::collections::BTreeSet;

use rusqlite::{params, Connection};

use super::delegate_guards;
use super::delegate_receipts::{of_queued, of_worker};
use super::identity::{agent_for_conversation, Agent};
use crate::orchestration::delegate::{DispatchPolicy, Entry};
use crate::orchestration::delegate_item::{DelegateItem, ITEMS_PER_CALL_MAX};
use crate::orchestration::delegation_policy::PARENT_WINDOW_MAX;
use crate::orchestration::dependency_graph::{self, Node};
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::role_resolver::CallerFacts;
use crate::store::db_error;
use crate::store::orchestration::MutationCapability;

pub struct Prepared {
    pub caller: Agent,
    pub facts: CallerFacts,
    pub entries: Vec<Entry>,
}

/// The agent a conversation is, if it may delegate at all.
pub(super) fn delegating_caller(
    connection: &Connection,
    conversation_id: &str,
) -> Result<Agent, ServiceRefusal> {
    let caller = agent_for_conversation(connection, conversation_id)?
        .ok_or_else(|| ServiceRefusal::new("not_found"))?;
    if caller.role != "orchestrator" {
        return Err(ServiceRefusal::new("not_allowed"));
    }
    if !caller.live {
        return Err(ServiceRefusal::new("parent_closed"));
    }
    Ok(caller)
}

/// What the role resolver needs to know about the caller.
fn caller_facts(connection: &Connection, caller: &Agent) -> Result<CallerFacts, String> {
    let (thread_id, mutation): (Option<String>, String) = connection
        .query_row(
            "SELECT run.thread_id, worker.mutation_capability
             FROM orchestration_workers AS worker JOIN runs AS run ON run.id = worker.run_id
             WHERE worker.id = ?1",
            params![caller.worker_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(db_error)?;
    let isolated = thread_id.as_deref() != Some(caller.worktree_key.as_str());
    Ok(CallerFacts {
        depth: caller.path.depth(),
        worktree_depth: i64::from(isolated),
        can_delegate: true,
        // The chat itself is a person's session and may always edit.
        mutation: if caller.path.is_root() && !is_external_run(connection, &caller.run_id)? {
            MutationCapability::Mutating
        } else {
            MutationCapability::parse(&mutation)
        },
    })
}

pub fn prepare(
    connection: &Connection,
    conversation_id: &str,
    items: &[DelegateItem],
    window: Option<u32>,
    policy: &DispatchPolicy,
) -> Result<Prepared, ServiceRefusal> {
    let caller = delegating_caller(connection, conversation_id)?;
    let facts = caller_facts(connection, &caller)?;
    if items.is_empty() || items.len() > ITEMS_PER_CALL_MAX {
        return Err(ServiceRefusal::invalid_argument("items"));
    }
    if window.is_some_and(|w| w == 0 || w > PARENT_WINDOW_MAX) {
        return Err(ServiceRefusal::invalid_argument("window"));
    }
    let mut entries = Vec::new();
    for item in items {
        item.validate()?;
        let identity = item.identity(&caller.worker_id, window);
        let name = item.resolved_name(&identity);
        let replay = find_replay(connection, &caller, &identity, &name)?;
        entries.push(Entry {
            item: item.clone(),
            identity,
            name,
            replay,
            resolved: None,
        });
    }
    check_call(connection, &caller, &entries, policy)?;
    Ok(Prepared {
        caller,
        facts,
        entries,
    })
}

/// Everything that decides whether the fresh items of a call may be admitted, in the order a caller learns it.
pub(super) fn check_call(
    connection: &Connection,
    caller: &Agent,
    entries: &[Entry],
    policy: &DispatchPolicy,
) -> Result<(), ServiceRefusal> {
    let fresh: Vec<&Entry> = entries.iter().filter(|e| e.replay.is_none()).collect();
    if fresh.is_empty() {
        return Ok(());
    }
    let nodes: Vec<Node> = fresh
        .iter()
        .map(|e| Node {
            name: e.name.clone(),
            depends_on: e.item.depends_on.clone(),
        })
        .collect();
    dependency_graph::check(&nodes, &child_names(connection, &caller.worker_id)?)?;
    delegate_guards::check(connection, caller, &fresh, policy)
}

/// The names of the parent's children, started and queued.
fn child_names(connection: &Connection, parent_id: &str) -> Result<BTreeSet<String>, String> {
    connection
        .prepare(
            "SELECT name FROM orchestration_workers WHERE parent_worker_id = ?1 AND name IS NOT NULL
             UNION SELECT name FROM orchestration_queued_requests
                   WHERE parent_worker_id = ?1 AND name IS NOT NULL",
        )
        .map_err(db_error)?
        .query_map(params![parent_id], |r| r.get(0))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// The receipt of an earlier call with this key, or `conflict` when the same
/// key now asks for something else.
pub(super) fn find_replay(
    connection: &Connection,
    caller: &Agent,
    identity: &crate::orchestration::delegate_item::Identity,
    name: &str,
) -> Result<Option<crate::orchestration::delegate::Receipt>, ServiceRefusal> {
    let found: Option<(String, Option<String>, bool)> = connection
        .prepare(
            "SELECT id, request_sha256, 0 FROM orchestration_workers
             WHERE parent_worker_id = ?1 AND item_key = ?2
             UNION ALL
             SELECT queue_id, request_sha256, 1 FROM orchestration_queued_requests
             WHERE parent_worker_id = ?1 AND item_key = ?2",
        )
        .map_err(db_error)?
        .query_map(params![caller.worker_id, identity.item_key], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(db_error)?
        .next()
        .transpose()
        .map_err(db_error)?;
    let Some((id, request_sha256, queued)) = found else {
        return Ok(None);
    };
    if request_sha256.as_deref() != Some(identity.request_sha256.as_str()) {
        return Err(ServiceRefusal::new("conflict").with("name", name));
    }
    let receipt = if queued {
        of_queued(connection, &id, None)?
    } else {
        of_worker(connection, &id)?
    };
    Ok(Some(receipt))
}

fn is_external_run(connection: &Connection, run_id: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT trigger='external_mcp' FROM runs WHERE id=?1",
            [run_id],
            |r| r.get(0),
        )
        .map_err(db_error)
}
