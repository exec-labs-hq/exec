//! T1: admit the items of a delegate call, all or none, in one write transaction.
//!
//! Nothing here starts a process or touches a file. It records the items in the
//! queue, lets the dispatcher start what may start now, and returns receipts.
//! The engine launches what the dispatcher started, after this commits.

use rusqlite::{params, Connection, TransactionBehavior};
use uuid::Uuid;

use super::delegate_guards::budget_left;
use super::delegate_prepare::{check_call, delegating_caller, find_replay, prepare, Prepared};
use super::delegate_receipts::{of_queued, of_worker, Wait};
use super::dispatch_apply::run_pass;
use super::identity::Agent;
use super::lease::{holder, release};
use super::worker_view::truncate_title;
use crate::orchestration::delegate::{
    DelegateReply, DispatchPolicy, Entry, Receipt, ReceiptState, Totals,
};
use crate::orchestration::delegate_item::DelegateItem;
use crate::orchestration::dispatcher::{BlockReason, Decision};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

impl Store {
    /// The read-only half of a delegate call. See [`prepare`].
    pub fn orchestration_delegate_prepare(
        &self,
        conversation_id: &str,
        items: &[DelegateItem],
        window: Option<u32>,
        policy: &DispatchPolicy,
    ) -> Result<Prepared, ServiceRefusal> {
        let connection = self.lock_connection()?;
        prepare(&connection, conversation_id, items, window, policy)
    }

    /// Admit `entries` in one immediate transaction. Each fresh entry carries its resolved role.
    /// The returned flag is true only when this committed call created new rows.
    pub fn orchestration_delegate_admit(
        &self,
        conversation_id: &str,
        entries: Vec<Entry>,
        window: Option<u32>,
        policy: &DispatchPolicy,
        now_ms: i64,
    ) -> Result<(DelegateReply, bool), ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let reply = admit(
            &transaction,
            conversation_id,
            entries,
            window,
            policy,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(reply)
    }
}

fn admit(
    connection: &Connection,
    conversation_id: &str,
    mut entries: Vec<Entry>,
    window: Option<u32>,
    policy: &DispatchPolicy,
    now_ms: i64,
) -> Result<(DelegateReply, bool), ServiceRefusal> {
    let caller = delegating_caller(connection, conversation_id)?;
    // A concurrent call may have created an item since the service looked.
    for entry in &mut entries {
        if entry.replay.is_none() {
            entry.replay = find_replay(connection, &caller, &entry.identity, &entry.name)?;
        }
    }
    check_call(connection, &caller, &entries, policy)?;

    let mut created = Vec::new();
    for entry in entries.iter().filter(|e| e.replay.is_none()) {
        created.push(enqueue(
            connection,
            &caller,
            conversation_id,
            entry,
            now_ms,
        )?);
    }
    if created.is_empty() {
        return reply(connection, &caller, &entries, &[], &[], false).map(|reply| (reply, false));
    }
    if let Some(window) = window {
        connection
            .execute(
                "UPDATE orchestration_workers SET max_active = ?2 WHERE id = ?1",
                params![caller.worker_id, window],
            )
            .map_err(db_error)?;
    }
    let lease_released = hand_over_pen(connection, &caller, &entries, now_ms)?;
    let decisions = run_pass(connection, &caller.run_id, policy, now_ms)?;
    reply(
        connection,
        &caller,
        &entries,
        &created,
        &decisions,
        lease_released,
    )
    .map(|reply| (reply, true))
}

/// A caller that holds its worktree's lease gives it up when it delegates a writer
/// for that worktree, and takes it back with `orchestration_lease` before it writes.
fn hand_over_pen(
    connection: &Connection,
    caller: &Agent,
    entries: &[Entry],
    now_ms: i64,
) -> Result<bool, ServiceRefusal> {
    let delegates_a_writer = entries.iter().any(|e| {
        e.replay.is_none()
            && e.item.isolation == crate::orchestration::types::SwarmIsolation::Shared
            && e.resolved
                .as_ref()
                .is_some_and(|r| r.snapshot.mutation.is_mutating())
    });
    let holds = holder(connection, &caller.worktree_key, now_ms)?
        .is_some_and(|h| h.worker_id == caller.worker_id);
    if delegates_a_writer && holds {
        release(connection, &caller.worktree_key, &caller.worker_id, now_ms)?;
        return Ok(true);
    }
    Ok(false)
}

/// Store a fresh item in the queue. Returns the id it will have as a worker.
fn enqueue(
    connection: &Connection,
    caller: &Agent,
    caller_conversation_id: &str,
    entry: &Entry,
    now_ms: i64,
) -> Result<String, ServiceRefusal> {
    let resolved = entry
        .resolved
        .as_ref()
        .ok_or_else(|| "A fresh item reached admission without a role.".to_string())?;
    let snapshot = &resolved.snapshot;
    let queue_id = next_queue_id(connection)?;
    let (user_id, thread_id): (String, String) = connection
        .query_row(
            "SELECT user_id, thread_id FROM runs WHERE id = ?1",
            params![caller.run_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(db_error)?;
    let conversation: Option<String> = connection
        .query_row(
            "SELECT parent_conversation_id FROM runs WHERE id = ?1",
            params![caller.run_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .map_err(db_error)?
        .filter(|s| !s.is_empty())
        .or_else(|| {
            (!caller_conversation_id.starts_with("external:"))
                .then(|| caller_conversation_id.to_string())
        });
    let depends_on = serde_json::to_string(&entry.item.depends_on).map_err(|e| e.to_string())?;
    connection
        .execute(
            "INSERT INTO orchestration_queued_requests(
               queue_id, user_id, thread_id, parent_conversation_id, role_id, task, title,
               requested_agent_id, created_at_ms, parent_worker_id, tree_role, parent_run_id, name,
               isolation, base_commit_sha, depends_on_json, role_source, role_snapshot_json,
               role_snapshot_sha256, item_key, request_sha256
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
            params![
                queue_id,
                user_id,
                thread_id,
                conversation,
                snapshot.role_id,
                entry.item.task,
                entry
                    .item
                    .title
                    .as_deref()
                    .map(str::trim)
                    .filter(|title| !title.is_empty() && !title.eq_ignore_ascii_case(&snapshot.name))
                    .and_then(crate::store::conversations::derive_conversation_title)
                    .or_else(|| crate::store::conversations::derive_conversation_title(&entry.item.task))
                    .unwrap_or_else(|| truncate_title(&snapshot.name)),
                entry.item.agent,
                now_ms,
                caller.worker_id,
                if snapshot.can_delegate { "orchestrator" } else { "worker" },
                caller.run_id,
                entry.name,
                entry.item.isolation.as_str(),
                entry.item.base_commit_sha,
                depends_on,
                snapshot.source.as_str(),
                resolved.snapshot_json,
                resolved.snapshot_sha256,
                entry.identity.item_key,
                entry.identity.request_sha256,
            ],
        )
        .map_err(db_error)?;
    Ok(queue_id)
}

/// An id that sorts in the order items were queued, so the dispatcher starts
/// the items of a call, and of calls one after another, in the order asked.
/// Dispatch breaks ties between items queued in the same millisecond by id.
fn next_queue_id(connection: &Connection) -> Result<String, String> {
    let sequence: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(rowid), 0) + 1 FROM orchestration_queued_requests",
            [],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    Ok(format!("w_{sequence:012}_{}", Uuid::new_v4().simple()))
}

/// A receipt per item, in the order asked, and what the call did in all.
fn reply(
    connection: &Connection,
    caller: &Agent,
    entries: &[Entry],
    created: &[String],
    decisions: &[Decision],
    lease_released: bool,
) -> Result<DelegateReply, ServiceRefusal> {
    let mut ids = created.iter();
    let mut receipts = Vec::new();
    for entry in entries {
        receipts.push(match &entry.replay {
            Some(receipt) => receipt.clone(),
            None => {
                let id = ids
                    .next()
                    .ok_or_else(|| "An admitted item has no id.".to_string())?;
                receipt_for(connection, id, decisions)?
            }
        });
    }
    let count = |state| receipts.iter().filter(|r| r.state == state).count() as i64;
    let totals = Totals {
        accepted: receipts.len() as i64,
        running: count(ReceiptState::Starting),
        queued: count(ReceiptState::Queued),
        blocked: count(ReceiptState::Blocked),
        run_budget_left: budget_left(connection, &caller.run_id)?.max(0),
    };
    Ok(DelegateReply {
        receipts,
        totals,
        lease_released,
    })
}

/// What an item became: a worker if the dispatcher started or refused it, else a queue row.
fn receipt_for(
    connection: &Connection,
    id: &str,
    decisions: &[Decision],
) -> Result<Receipt, String> {
    let started: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers WHERE id = ?1)",
            params![id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    if started {
        return of_worker(connection, id);
    }
    let wait = decisions.iter().find_map(|decision| match decision {
        Decision::Block {
            queue_id,
            waiting_on,
            reason,
        } if queue_id == id && *reason != BlockReason::DependencyPending => Some(Wait {
            reason: reason.code(),
            on: waiting_on.first().cloned(),
        }),
        _ => None,
    });
    of_queued(connection, id, wait)
}
