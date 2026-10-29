//! Who may say what to whom, as one pure function.
//!
//! The tree is hub-and-spoke. A parent orders its direct children and a child
//! reports to its parent. Nobody else talks: sibling chat is refused so one
//! agent can never steer another sideways. A person may speak to any agent, and
//! the system may announce events. The ledger-dependent checks (the question
//! being answered is still open, rates, a closed recipient) live in the service.

use super::address::AgentPath;
use super::message::{Authority, MessageKind, Relation};

/// Who is sending.
#[derive(Debug, Clone, Copy)]
pub enum Sender<'a> {
    Agent(&'a AgentPath),
    /// A person in the Console.
    User,
    /// Exec itself.
    System,
}

/// What a sender wants to deliver.
#[derive(Debug, Clone, Copy)]
pub struct Request<'a> {
    pub sender: Sender<'a>,
    pub recipient: &'a AgentPath,
    pub kind: MessageKind,
    /// Interrupt the recipient's current turn. Only a directive may.
    pub interrupt: bool,
    /// The message answers a permission prompt inside a terminal agent.
    pub answers_permission_prompt: bool,
}

/// How the recipient sees the message, and how much weight it carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Verdict {
    pub relation: Relation,
    pub authority: Authority,
}

/// Why a message is refused. Each maps to one `details.code`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The recipient is not the sender's parent or direct child.
    NotRelated,
    /// The recipient is the sender itself or is below a direct child.
    InvalidRecipient,
    /// The relation does not allow this kind, or `interrupt` is set on a non-directive.
    NotAllowedKind,
    /// Only a person may approve a terminal agent's action.
    PersonOnly,
}

impl Refusal {
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotRelated => "not_related",
            Self::InvalidRecipient => "invalid_recipient",
            Self::NotAllowedKind => "not_allowed_kind",
            Self::PersonOnly => "person_only",
        }
    }
}

/// Decide whether `request` may be delivered.
pub fn authorize(request: &Request<'_>) -> Result<Verdict, Refusal> {
    use MessageKind::{Answer, Directive, Hint, Question, Result as Report, Status};

    let (relation, allowed): (_, &[MessageKind]) = match request.sender {
        Sender::User => (Relation::User, &[Directive, Answer, Hint]),
        Sender::System => (Relation::System, &[Status, Hint, Question]),
        Sender::Agent(sender) => match sender.relation_to(request.recipient) {
            Some(relation @ Relation::Parent) => (relation, &[Directive, Hint, Answer]),
            Some(relation) => (relation, &[Status, Question, Hint, Report]),
            None if sender == request.recipient || sender.is_ancestor_of(request.recipient) => {
                return Err(Refusal::InvalidRecipient)
            }
            None => return Err(Refusal::NotRelated),
        },
    };
    if !allowed.contains(&request.kind) || (request.interrupt && request.kind != Directive) {
        return Err(Refusal::NotAllowedKind);
    }
    if request.kind == Answer
        && request.answers_permission_prompt
        && !matches!(request.sender, Sender::User)
    {
        return Err(Refusal::PersonOnly);
    }
    Ok(Verdict {
        relation,
        authority: authority_of(relation, request.kind),
    })
}

/// A person's message is always an order. A parent's directive and answer are
/// orders and its hint is advice. Everything from a child or the system is
/// information, which the recipient weighs and may decline.
fn authority_of(relation: Relation, kind: MessageKind) -> Authority {
    match relation {
        Relation::User => Authority::Directive,
        Relation::Parent if kind != MessageKind::Hint => Authority::Directive,
        _ => Authority::Advisory,
    }
}
