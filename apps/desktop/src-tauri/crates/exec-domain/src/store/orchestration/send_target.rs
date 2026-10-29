//! Who a send is for, and whether the sender may speak to them.

use rusqlite::Connection;

use super::identity::{agent_by_path, live_children, parent_of, Agent};
use super::message_rows::{message_by_id, MessageRow};
use crate::orchestration::address::AgentPath;
use crate::orchestration::authority::{authorize, Request, Sender as From, Verdict};
use crate::orchestration::delegation_policy::TERMINAL_INPUT_MAX_CHARS;
use crate::orchestration::message::{MessageKind, SenderKind};
use crate::orchestration::outgoing::Outgoing;
use crate::orchestration::refusal::ServiceRefusal;

/// The agents `to` names, from the caller's own place in the tree.
pub(super) fn resolve(
    connection: &Connection,
    caller: &Agent,
    to: &str,
) -> Result<Vec<Agent>, ServiceRefusal> {
    let invalid = || ServiceRefusal::new("invalid_recipient");
    match to {
        "parent" => parent_of(connection, caller)?
            .map(|parent| vec![parent])
            .ok_or_else(|| ServiceRefusal::new("no_parent")),
        "children" => {
            let children = live_children(connection, caller)?;
            if children.is_empty() {
                return Err(invalid());
            }
            Ok(children)
        }
        _ => {
            let path = if to.starts_with('/') {
                AgentPath::parse(to).map_err(|_| invalid())?
            } else {
                caller.path.child(to).map_err(|_| invalid())?
            };
            agent_by_path(connection, &caller.run_id, &path)?
                .map(|agent| vec![agent])
                .ok_or_else(invalid)
        }
    }
}

/// Whether the sender may speak to `recipient` at all, before anything is stored.
pub(super) fn judge(
    connection: &Connection,
    caller: &Agent,
    recipient: &Agent,
    outgoing: &Outgoing,
) -> Result<Verdict, ServiceRefusal> {
    let asked = match (outgoing.kind, outgoing.re.as_deref()) {
        (MessageKind::Answer, Some(re)) => Some(open_question(connection, caller, recipient, re)?),
        _ => None,
    };
    let verdict = authorize(&Request {
        sender: From::Agent(&caller.path),
        recipient: &recipient.path,
        kind: outgoing.kind,
        interrupt: outgoing.interrupt,
        // A question from Exec itself is a terminal agent's prompt. Until its
        // kind is recorded, only a person may answer it.
        answers_permission_prompt: asked.is_some_and(|q| q.from_kind == SenderKind::System),
    })
    .map_err(|refusal| ServiceRefusal::new(refusal.code()))?;
    if !recipient.live {
        return Err(ServiceRefusal::new("recipient_closed"));
    }
    let typed = matches!(outgoing.kind, MessageKind::Directive | MessageKind::Answer);
    if recipient.terminal && typed && outgoing.text.chars().count() > TERMINAL_INPUT_MAX_CHARS {
        return Err(ServiceRefusal::new("too_long_for_terminal"));
    }
    Ok(verdict)
}

/// The still-open question `re` that `recipient` asked `caller`.
fn open_question(
    connection: &Connection,
    caller: &Agent,
    recipient: &Agent,
    re: &str,
) -> Result<MessageRow, ServiceRefusal> {
    let question = message_by_id(connection, re)?
        .filter(|q| q.kind == MessageKind::Question && q.to_worker_id == caller.worker_id)
        .filter(|q| {
            q.from_kind == SenderKind::System
                || q.from_worker_id.as_deref() == Some(&recipient.worker_id)
        })
        .ok_or_else(|| ServiceRefusal::invalid_argument("re"))?;
    if question.resolved_at_ms.is_some() {
        return Err(ServiceRefusal::new("already_answered"));
    }
    Ok(question)
}
