//! Everything a person is told about work that happened while they were not
//! looking.
//!
//! One inbox, many producers. A producer's whole job is to say what is true;
//! reading, counting, interrupting, retaining, and routing are this module's,
//! once, for all of them. Adding a producer is a row in [`KINDS`] and a call to
//! [`crate::store::Store::upsert_notification`] or
//! [`crate::store::Store::reconcile_notifications`] - never a change here and
//! never a change to a surface.
//!
//! ## The two shapes
//!
//! An **event** happened: a Run finished, fifty Loops were due while Exec was
//! away. It is immutable and it is read once. An **alert** is true right now: a
//! Run is blocked. It has a lifetime, and it has to end by
//! itself when the condition ends - including when somebody else ends it on
//! another computer. Confusing the two is how an inbox fills with things that
//! stopped being true.
//!
//! ## The two ways a fact arrives
//!
//! Some facts are ours: a Run settles here, in a transaction, and the
//! notification is written from the same durable record. Others live elsewhere
//! and converge: a shared source reaches this computer whenever the
//! index is next read. The second kind is handled by reconciliation - a producer
//! states every condition currently open for its source, and anything of that
//! source not in the list is resolved.
//!
//! The rule that makes reconciliation safe is that **absence is only
//! information from a source that answered**. A failed read produces no list and
//! must never be reconciled, or one network blip would clear a workspace's
//! alerts. Unknown is not resolved.

/// Which shape of thing a notification is. See the module documentation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    /// True right now, and it will stop being true.
    Alert,
    /// It happened, and it stays happened.
    Event,
}

impl Shape {
    pub fn as_str(self) -> &'static str {
        match self {
            Shape::Alert => "alert",
            Shape::Event => "event",
        }
    }
}

/// Whether a person has something to do about it.
///
/// This is not a severity ladder. Two values, because there are only two
/// behaviours: something waiting for a person sorts above everything and may
/// interrupt them, and everything else waits to be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Action,
    Info,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Action => "action",
            Severity::Info => "info",
        }
    }
}

/// Whether this kind may interrupt somebody.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interrupt {
    /// May contribute to the one banner a delivery pass is allowed to show.
    Banner,
    /// Appears in the list and never interrupts. A Loop that succeeds every
    /// night for a year must not knock on the door 365 times.
    Silent,
}

/// One kind of notification, described once.
#[derive(Debug, Clone, Copy)]
pub struct KindSpec {
    pub kind: &'static str,
    pub source: &'static str,
    pub shape: Shape,
    pub severity: Severity,
    pub interrupt: Interrupt,
}

/// Every kind that may exist.
///
/// The only list. A write whose kind is not here is refused, so there is no way
/// to put something in somebody's inbox that nobody described - including from
/// the renderer, which is the one producer Exec does not compile.
pub const KINDS: &[KindSpec] = &[
    KindSpec {
        kind: "loops.engine.unhealthy",
        source: "loops.engine",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    KindSpec {
        kind: "loops.run.missed",
        source: "loops",
        shape: Shape::Event,
        severity: Severity::Info,
        interrupt: Interrupt::Silent,
    },
    // --- Loops ---------------------------------------------------------------
    KindSpec {
        kind: "loops.run.blocked",
        source: "loops",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    KindSpec {
        kind: "loops.run.failed",
        source: "loops",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    KindSpec {
        kind: "loops.run.time_limit",
        source: "loops",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    // An event, and silent: it happened, it is worth a line in the list, and
    // succeeding is not a reason to interrupt anybody.
    KindSpec {
        kind: "loops.run.ready",
        source: "loops",
        shape: Shape::Event,
        severity: Severity::Info,
        interrupt: Interrupt::Silent,
    },
    // --- Personal tasks ------------------------------------------------------
    // Only a person's own intervention interrupts. A finished result is an
    // event and silent: it waits in the inbox and in its chat.
    KindSpec {
        kind: "personal.work.needs_answer",
        source: "personal",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    KindSpec {
        kind: "personal.work.failed",
        source: "personal",
        shape: Shape::Alert,
        severity: Severity::Action,
        interrupt: Interrupt::Banner,
    },
    KindSpec {
        kind: "personal.work.ready",
        source: "personal",
        shape: Shape::Event,
        severity: Severity::Info,
        interrupt: Interrupt::Silent,
    },
];

/// What a kind is, or nothing if no such kind was described.
pub fn describe(kind: &str) -> Option<&'static KindSpec> {
    KINDS.iter().find(|spec| spec.kind == kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The registry is the contract. Two kinds with one name, or a kind whose
    /// source contradicts another of the same source, would make every rule
    /// downstream ambiguous.
    #[test]
    fn every_kind_is_described_exactly_once() {
        for spec in KINDS {
            assert_eq!(
                KINDS.iter().filter(|other| other.kind == spec.kind).count(),
                1,
                "{} is described more than once",
                spec.kind,
            );
            assert!(
                spec.kind.starts_with(spec.source),
                "{} does not name its own source, which is what the filters group by",
                spec.kind,
            );
        }
    }

    /// An event that resolves is a contradiction the schema also refuses, and an
    /// info-level interruption is a notification people learn to ignore.
    #[test]
    fn only_things_worth_interrupting_for_may_interrupt() {
        for spec in KINDS {
            if spec.interrupt == Interrupt::Banner {
                assert_eq!(
                    spec.severity,
                    Severity::Action,
                    "{} interrupts without anything to do about it",
                    spec.kind,
                );
            }
        }
    }
}
