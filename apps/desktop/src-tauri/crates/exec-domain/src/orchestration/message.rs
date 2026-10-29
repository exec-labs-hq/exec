//! The vocabulary of the hub-and-spoke message ledger.
//!
//! Every enum here is stored as text, and each variant's text is exactly what
//! the `orchestration_messages` CHECK constraints accept. Relations are the
//! four a tree allows: there is no sibling.

use super::wire_enum::wire_enum;

wire_enum! {
    /// Who wrote a message.
    pub enum SenderKind {
        Agent = "agent",
        User = "user",
        System = "system",
    }
}

wire_enum! {
    /// What the sender is to the recipient, as the recipient sees it.
    pub enum Relation {
        Parent = "parent",
        Child = "child",
        User = "user",
        System = "system",
    }
}

wire_enum! {
    /// What a message is for.
    pub enum MessageKind {
        /// Progress. Never wakes anyone and a newer one replaces an older one.
        Status = "status",
        Question = "question",
        Answer = "answer",
        /// Advice between a parent and its direct child.
        Hint = "hint",
        /// An order that changes the recipient's task.
        Directive = "directive",
        /// The one message that finishes a worker.
        Result = "result",
    }
}

wire_enum! {
    /// Whether the recipient must follow a message or may weigh it.
    pub enum Authority {
        Directive = "directive",
        Advisory = "advisory",
    }
}

wire_enum! {
    /// How a worker's result ended.
    pub enum Outcome {
        Ok = "ok",
        Failed = "failed",
    }
}

wire_enum! {
    /// The lifecycle fact a system status message reports.
    pub enum SystemEvent {
        Started = "started",
        Interrupted = "interrupted",
        Nudged = "nudged",
        Finishing = "finishing",
        Settled = "settled",
        Promoted = "promoted",
    }
}

wire_enum! {
    /// Whether the worker sent its result or Exec wrote it from the last reply.
    pub enum ResultSource {
        Reported = "reported",
        Fallback = "fallback",
    }
}

wire_enum! {
    /// Why a question stopped being open.
    pub enum Resolution {
        Answered = "answered",
        Expired = "expired",
        Stopped = "stopped",
        Retried = "retried",
    }
}

/// How an inbox bound treats a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxClass {
    /// `status` and `hint`: the first to give way under pressure.
    Soft,
    /// `directive`, `question`, and `answer`: bounded, never evicted once accepted.
    Control,
    /// `result`: at most one per child, never refused.
    Exempt,
}

impl MessageKind {
    /// The inbox bound that applies to this kind.
    pub const fn inbox_class(self) -> InboxClass {
        match self {
            Self::Status | Self::Hint => InboxClass::Soft,
            Self::Directive | Self::Question | Self::Answer => InboxClass::Control,
            Self::Result => InboxClass::Exempt,
        }
    }

    /// Whether an unread message of this kind must survive retention pruning.
    pub const fn is_pinned_while_unread(self) -> bool {
        !matches!(self, Self::Status | Self::Hint)
    }
}
