//! `send` (T2) and `result` (T3): an agent talks to its parent or a child.
//!
//! One transaction. Who the caller is and who it may reach come from the ledger,
//! so nothing a sender writes can raise its rank. A repeat of a send returns its
//! first receipt without being judged again, and a finished worker may still ask
//! for exactly that.

use rusqlite::{params, Connection};

use super::gate::close as close_gate;
use super::identity::{agent_for_conversation, Agent};
use super::message_rows::MessageRow;
use super::messages::{find_sent, insert_message, InsertOutcome, NewMessage, Sender};
use super::messages_questions::resolve_question;
use super::reports::insert_report;
use super::send_limits::check_rate;
use super::send_target::{judge, resolve};
use crate::orchestration::authority::Verdict;
use crate::orchestration::delegation_policy::READBACK_MS;
use crate::orchestration::message::{MessageKind, Resolution, ResultSource, SenderKind};
use crate::orchestration::outgoing::{validate, Encoded, Outgoing};
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::report;
use crate::orchestration::types::SwarmIsolation;
use crate::orchestration::worktree_swarm::is_commit_id;
use crate::store::db_error;
use crate::store::mcp_capabilities::downgrade_to_readback;

/// One message stored, or the first receipt of a repeated send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delivered {
    pub message: MessageRow,
    pub replayed: bool,
}

/// What a send did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendReceipt {
    pub delivered: Vec<Delivered>,
    /// The sender just finished, so its running attempt must now be stopped and finalized.
    pub settled: bool,
}

impl SendReceipt {
    /// The agents that must be woken because something new reached them.
    pub fn recipients(&self) -> Vec<&str> {
        self.delivered
            .iter()
            .filter(|d| !d.replayed)
            .map(|d| d.message.to_worker_id.as_str())
            .collect()
    }
}

/// What to do for one recipient.
enum Plan {
    /// This exact send already happened: return its receipt.
    Replay(Box<MessageRow>),
    Fresh(Verdict),
}

/// Send `outgoing` as the agent behind `conversation_id`.
///
/// `result_commit_sha` is the commit the engine made of an isolated worker's end
/// state, required with a result from one. The caller runs this inside a
/// transaction that takes the write lock first.
pub fn send(
    connection: &Connection,
    conversation_id: &str,
    outgoing: &Outgoing,
    result_commit_sha: Option<&str>,
    now_ms: i64,
) -> Result<SendReceipt, ServiceRefusal> {
    send_with_source(
        connection,
        conversation_id,
        outgoing,
        result_commit_sha,
        ResultSource::Reported,
        now_ms,
    )
}

pub(super) fn send_with_source(
    connection: &Connection,
    conversation_id: &str,
    outgoing: &Outgoing,
    result_commit_sha: Option<&str>,
    source: ResultSource,
    now_ms: i64,
) -> Result<SendReceipt, ServiceRefusal> {
    let encoded = validate(outgoing)?;
    let caller = agent_for_conversation(connection, conversation_id)?
        .ok_or_else(|| ServiceRefusal::new("not_found"))?;
    if !caller.live {
        return repeat_only(connection, &caller, outgoing);
    }
    let recipients = resolve(connection, &caller, &outgoing.to)?;
    let is_result = outgoing.kind == MessageKind::Result;
    if is_result {
        check_can_finish(connection, &caller, result_commit_sha)?;
    }
    // Judge every recipient before storing for any, so a refusal stores nothing.
    let mut plans = Vec::new();
    for recipient in &recipients {
        let first = find_sent(
            connection,
            &caller.run_id,
            caller.path.as_str(),
            &outgoing.key,
            Some(&recipient.worker_id),
        )?;
        plans.push(match first {
            Some(message) => Plan::Replay(Box::new(message)),
            None => Plan::Fresh(judge(connection, &caller, recipient, outgoing)?),
        });
    }
    let mut delivered = Vec::new();
    for (recipient, plan) in recipients.iter().zip(plans) {
        delivered.push(match plan {
            Plan::Replay(message) => Delivered {
                message: *message,
                replayed: true,
            },
            Plan::Fresh(verdict) => store_one(
                connection, &caller, recipient, verdict, outgoing, &encoded, source, now_ms,
            )?,
        });
    }
    let fresh = delivered.iter().any(|d| !d.replayed);
    if is_result && fresh {
        finish(
            connection,
            &caller,
            conversation_id,
            result_commit_sha,
            now_ms,
        )?;
    }
    Ok(SendReceipt {
        delivered,
        settled: is_result && fresh,
    })
}

/// A finished agent may only repeat a send it already made.
fn repeat_only(
    connection: &Connection,
    caller: &Agent,
    outgoing: &Outgoing,
) -> Result<SendReceipt, ServiceRefusal> {
    let first = find_sent(
        connection,
        &caller.run_id,
        caller.path.as_str(),
        &outgoing.key,
        None,
    )?;
    match first {
        Some(message) => Ok(SendReceipt {
            delivered: vec![Delivered {
                message,
                replayed: true,
            }],
            settled: false,
        }),
        None => Err(ServiceRefusal::new("already_settled")),
    }
}

#[allow(clippy::too_many_arguments)]
fn store_one(
    connection: &Connection,
    caller: &Agent,
    recipient: &Agent,
    verdict: Verdict,
    outgoing: &Outgoing,
    encoded: &Encoded,
    source: ResultSource,
    now_ms: i64,
) -> Result<Delivered, ServiceRefusal> {
    // A result longer than a dependent reads is kept whole as a report. The message carries the
    // text itself while that fits, and otherwise its first part and where the rest is.
    let kept = (outgoing.kind == MessageKind::Result)
        .then(|| report::keep(&outgoing.text))
        .flatten();
    let carried = kept.as_ref().map_or(outgoing.text.as_str(), |k| &k.carried);
    let new = NewMessage {
        run_id: &caller.run_id,
        from: Sender {
            kind: SenderKind::Agent,
            worker_id: Some(&caller.worker_id),
            generation: Some(caller.generation),
            path: caller.path.as_str(),
        },
        to_worker_id: &recipient.worker_id,
        to_path: recipient.path.as_str(),
        relation: verdict.relation,
        kind: outgoing.kind,
        authority: verdict.authority,
        re_message_id: outgoing.re.as_deref(),
        interrupt: outgoing.interrupt,
        outcome: outgoing.outcome,
        metrics_json: encoded.metrics_json.as_deref(),
        text: carried,
        artifacts_json: &encoded.artifacts_json,
        idempotency_key: &outgoing.key,
        event: None,
        about_worker_id: None,
        result_source: outgoing.outcome.map(|_| source),
        report_id: kept.as_ref().map(|k| k.id.as_str()),
        now_ms,
    };
    check_rate(
        connection,
        caller,
        &recipient.worker_id,
        outgoing.interrupt,
        now_ms,
    )?;
    match insert_message(connection, &new)? {
        InsertOutcome::Inserted(message) => {
            if let Some(kept) = &kept {
                insert_report(connection, &kept.id, caller, &outgoing.text, now_ms)?;
            }
            if let (MessageKind::Answer, Some(re)) = (outgoing.kind, &outgoing.re) {
                resolve_question(connection, re, Resolution::Answered, now_ms)?;
            }
            Ok(Delivered {
                message,
                replayed: false,
            })
        }
        InsertOutcome::Replayed(message) => Ok(Delivered {
            message,
            replayed: true,
        }),
        InsertOutcome::InboxFull => Err(ServiceRefusal::new("inbox_full")),
    }
}

/// A worker finishes only when nothing it started is still going.
fn check_can_finish(
    connection: &Connection,
    caller: &Agent,
    result_commit_sha: Option<&str>,
) -> Result<(), ServiceRefusal> {
    let outstanding: i64 = connection
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM orchestration_workers
                WHERE parent_worker_id = ?1 AND state IN ('starting', 'active'))
             + (SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_worker_id = ?1)",
            params![caller.worker_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if outstanding > 0 {
        return Err(ServiceRefusal::new("children_outstanding").with("outstanding", outstanding));
    }
    let isolated = caller.isolation == SwarmIsolation::Worktree;
    // A full commit id, as git prints it, which is what the ledger stores.
    if isolated && !result_commit_sha.is_some_and(|sha| sha.len() == 40 && is_commit_id(sha)) {
        return Err(ServiceRefusal::invalid_argument("resultCommitSha"));
    }
    Ok(())
}

/// The sender's turn becomes `settling`, its gate closes, and its capability can only read back.
fn finish(
    connection: &Connection,
    caller: &Agent,
    conversation_id: &str,
    result_commit_sha: Option<&str>,
    now_ms: i64,
) -> Result<(), ServiceRefusal> {
    let changed = connection
        .execute(
            "UPDATE orchestration_workers
             SET turn_phase = 'settling', result_commit_sha = COALESCE(?3, result_commit_sha),
                 updated_at_ms = ?4
             WHERE id = ?1 AND current_generation = ?2 AND turn_phase <> 'settling'",
            params![
                caller.worker_id,
                caller.generation,
                result_commit_sha,
                now_ms
            ],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Err(ServiceRefusal::new("already_settled"));
    }
    // A finished agent admits no more children, whatever its turn does next.
    close_gate(connection, &caller.worker_id, now_ms)?;
    downgrade_to_readback(connection, conversation_id, now_ms + READBACK_MS)?;
    Ok(())
}
