//! The JSON each swarm tool returns, in the shapes `protocol.md` fixes.

use exec_domain::orchestration::delegate::{DelegateReply, Receipt};
use exec_domain::orchestration::service::{Catalog, CatalogAgent, Promoted, WaitResult};
use exec_domain::store::orchestration::{
    AgentStop, DigestRow, EnvelopePage, LeaseState, RosterRow, SendReceipt, Status,
};
use serde_json::{json, Map, Value};

use super::lead_arguments::page_text;

/// A JSON object holding only the entries that have a value.
fn compact(entries: Vec<(&str, Option<Value>)>) -> Value {
    Value::Object(
        entries
            .into_iter()
            .filter_map(|(key, value)| Some((key.to_string(), value?)))
            .collect::<Map<_, _>>(),
    )
}

pub(super) fn sent(receipt: &SendReceipt) -> Value {
    let first = &receipt.delivered[0];
    compact(vec![
        ("messageId", Some(json!(first.message.message_id))),
        ("recipients", Some(json!(receipt.delivered.len()))),
        ("replayed", Some(json!(first.replayed))),
        ("state", Some(json!("queued"))),
        ("lane", Some(json!("none"))),
        // A long result was kept whole, and its sender can name where.
        (
            "reportId",
            first.message.report_id.as_ref().map(|id| json!(id)),
        ),
    ])
}

pub(super) fn wait(done: &WaitResult) -> Value {
    json!({
        "ready": done.ready,
        "reason": done.reason.as_str(),
        "unread": done.unread,
        "summary": done.summary.iter().map(|entry| json!({
            "id": entry.id, "from": entry.from, "kind": entry.kind.as_str(),
        })).collect::<Vec<_>>(),
    })
}

fn receipt(receipt: &Receipt) -> Value {
    compact(vec![
        ("name", Some(json!(receipt.name))),
        ("path", Some(json!(receipt.path))),
        ("workerId", Some(json!(receipt.worker_id))),
        ("mode", Some(json!(receipt.mode.map(|m| m.as_str())))),
        ("isolation", Some(json!(receipt.isolation.as_str()))),
        ("worktreeId", receipt.worktree_id.as_ref().map(|v| json!(v))),
        ("portOffset", receipt.port_offset.map(|v| json!(v))),
        (
            "baseCommitSha",
            receipt.base_commit_sha.as_ref().map(|v| json!(v)),
        ),
        ("roleSource", Some(json!(receipt.role_source))),
        ("roleName", Some(json!(receipt.role_name))),
        ("state", Some(json!(receipt.state.as_str()))),
        ("queuePosition", receipt.queue_position.map(|v| json!(v))),
        ("reasonCode", receipt.reason_code.as_ref().map(|v| json!(v))),
        ("waitingOn", receipt.waiting_on.as_ref().map(|v| json!(v))),
    ])
}

pub(super) fn delegate(reply: &DelegateReply) -> Value {
    compact(vec![
        (
            "receipts",
            Some(Value::Array(reply.receipts.iter().map(receipt).collect())),
        ),
        (
            "totals",
            Some(json!({
                "accepted": reply.totals.accepted,
                "running": reply.totals.running,
                "queued": reply.totals.queued,
                "blocked": reply.totals.blocked,
                "runBudgetLeft": reply.totals.run_budget_left,
            })),
        ),
        ("leaseReleased", reply.lease_released.then_some(json!(true))),
    ])
}

fn agent(agent: &CatalogAgent) -> Value {
    compact(vec![
        ("agentId", Some(json!(agent.agent_id))),
        ("mode", Some(json!(agent.mode.as_str()))),
        ("tier", Some(json!(agent.tier))),
        ("ready", Some(json!(agent.ready))),
        ("reason", agent.reason.map(|r| json!(r))),
        // Only said when false: a read-only worker cannot run on this agent.
        (
            "canTakeReadOnly",
            (agent.can_take_read_only == Some(false)).then_some(json!(false)),
        ),
        (
            "models",
            (!agent.models.is_empty()).then(|| {
                json!(agent
                    .models
                    .iter()
                    .map(|m| json!({ "id": m.id, "efforts": m.efforts }))
                    .collect::<Vec<_>>())
            }),
        ),
    ])
}

pub(super) fn catalog(catalog: &Catalog) -> Value {
    let capacity = &catalog.capacity;
    json!({
        "roles": catalog.roles.iter().map(|role| json!({
            "roleId": role.role_id,
            "name": role.name,
            "description": role.description,
            "mutation": role.mutation.as_str(),
            "canDelegate": role.can_delegate,
            "agents": role.agents.iter().map(agent).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "swarm": {
            "enabled": catalog.swarm.enabled,
            "reason": catalog.swarm.reason,
        },
        "capacity": {
            "canStartReadOnly": capacity.can_start_read_only,
            "canStartMutating": capacity.can_start_mutating,
            "canStartManaged": capacity.can_start_managed,
            "activeInRun": capacity.active_in_run,
            "queueDepth": capacity.queue_depth,
            "writeLeaseHolder": capacity.write_lease_holder,
            "depthRemaining": capacity.depth_remaining,
            "worktreeDepthRemaining": capacity.worktree_depth_remaining,
            "windowFree": capacity.window_free,
            "windowSize": capacity.window_size,
            "runBudgetLeft": capacity.run_budget_left,
            "rsiSwarmEnabled": catalog.rsi_swarm_enabled,
            "canSpawnWorktree": capacity.can_spawn_worktree,
            "activeRsiWorktrees": capacity.active_rsi_worktrees,
            "maxRsiWorktrees": exec_domain::orchestration::delegation_policy::MAX_RSI_WORKTREES_PER_COHORT,
        },
        "adhoc": {
            "allowed": catalog.adhoc.allowed,
            "mayCreateWriters": catalog.adhoc.may_create_writers,
            "maxInstructionChars": exec_domain::orchestration::adhoc_spec::INSTRUCTIONS_MAX_CHARS,
            "childMutationCeiling": catalog.adhoc.child_mutation_ceiling.as_str(),
            "canDelegate": catalog.adhoc.can_delegate,
            "agents": catalog.adhoc.agents.iter().map(agent).collect::<Vec<_>>(),
        },
    })
}

fn roster_row(row: &RosterRow) -> Value {
    compact(vec![
        ("path", Some(json!(row.path))),
        ("role", Some(json!(row.role))),
        ("roleSource", Some(json!(row.role_source))),
        ("savedRoleId", row.saved_role_id.as_ref().map(|v| json!(v))),
        ("title", Some(json!(row.title))),
        ("mode", row.mode.as_ref().map(|v| json!(v))),
        ("tier", row.tier.as_ref().map(|v| json!(v))),
        ("state", Some(json!(row.state))),
        ("depth", Some(json!(row.depth))),
        ("isolation", Some(json!(row.isolation))),
        ("worktreeId", row.worktree_id.as_ref().map(|v| json!(v))),
        ("portOffset", row.port_offset.map(|v| json!(v))),
        (
            "baseCommitSha",
            row.base_commit_sha.as_ref().map(|v| json!(v)),
        ),
        (
            "resultCommitSha",
            row.result_commit_sha.as_ref().map(|v| json!(v)),
        ),
        ("metrics", row.metrics.clone()),
        ("promoted", row.promoted.then_some(json!(true))),
        (
            "observed",
            Some(compact(vec![
                ("phase", Some(json!(row.state))),
                ("activity", row.activity.as_ref().map(|v| json!(v))),
                ("idleMs", row.idle_ms.map(|v| json!(v))),
            ])),
        ),
        (
            "declared",
            row.declared
                .as_ref()
                .map(|(words, at)| json!({ "text": words, "atMs": at })),
        ),
        ("holdsWriteLease", Some(json!(row.holds_write_lease))),
        ("queuedForMs", row.queued_for_ms.map(|v| json!(v))),
        ("openQuestions", Some(json!(row.open_questions))),
        ("unread", Some(json!(row.unread))),
    ])
}

fn digest_row(row: &DigestRow) -> Value {
    json!({ "state": row.state, "count": row.count, "sample": row.sample })
}

fn page(page: &EnvelopePage) -> Value {
    json!({
        "entries": page.entries,
        "unread": page.unread,
        "hasMore": page.has_more,
        "cursor": page.cursor.to_string(),
    })
}

pub(super) fn status(status: &Status) -> Value {
    let me = &status.me;
    // The parent leads the roster, so one list reads from the caller's boss downward.
    let rows: Vec<Value> = status
        .parent
        .iter()
        .chain(&status.roster)
        .map(roster_row)
        .collect();
    compact(vec![
        (
            "self",
            Some(compact(vec![
                ("path", Some(json!(me.path))),
                ("role", Some(json!(me.role))),
                ("state", Some(json!(me.state))),
                ("isolation", Some(json!(me.isolation))),
                ("worktreeId", me.worktree_id.as_ref().map(|v| json!(v))),
                ("portOffset", me.port_offset.map(|v| json!(v))),
            ])),
        ),
        ("writeLeaseHolder", Some(json!(status.write_lease_holder))),
        ("roster", Some(Value::Array(rows))),
        (
            "digest",
            (!status.digest.is_empty())
                .then(|| Value::Array(status.digest.iter().map(digest_row).collect())),
        ),
        ("inbox", status.inbox.as_ref().map(page)),
        ("messages", status.messages.as_ref().map(page)),
        (
            "omitted",
            Some(
                json!({ "rosterRows": status.omitted_roster_rows, "messages": status.omitted_messages }),
            ),
        ),
        ("page", status.page.as_ref().map(|p| json!(page_text(p)))),
        ("cursor", Some(json!(status.cursor.to_string()))),
    ])
}

pub(super) fn stop(stop: &AgentStop) -> Value {
    compact(vec![
        ("state", Some(json!(stop.state.as_str()))),
        ("operationId", stop.operation_id.as_ref().map(|v| json!(v))),
        ("affected", Some(json!(stop.affected))),
    ])
}

pub(super) fn lease(state: &LeaseState) -> Value {
    let holder = state.holder.as_ref();
    compact(vec![
        ("held", Some(json!(holder.is_some()))),
        ("holder", Some(json!(holder.map(|h| h.path.as_str())))),
        ("worktreeKey", Some(json!(state.worktree_key))),
        ("fence", holder.map(|h| json!(h.fence))),
        (
            "expiresAtMs",
            holder.and_then(|h| h.expires_at_ms).map(|v| json!(v)),
        ),
        ("sinceMs", holder.map(|h| json!(h.acquired_at_ms))),
    ])
}

pub(super) fn promoted(promoted: &Promoted) -> Value {
    json!({
        "held": false,
        "holder": null,
        "worktreeKey": promoted.worktree_key,
        "promoted": {
            "winnerPath": promoted.winner_path,
            "resultCommitSha": promoted.result_commit_sha,
            "filesApplied": promoted.files_applied,
            "worktreesPruned": promoted.worktrees_pruned,
        },
    })
}

#[cfg(test)]
#[path = "replies_catalog_tests.rs"]
mod catalog_tests;
