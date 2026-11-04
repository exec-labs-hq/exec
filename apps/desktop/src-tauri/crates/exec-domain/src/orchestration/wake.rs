//! When an idle orchestrator should be given another turn.
//!
//! An Exec parent is a conversation, not a process. Between turns nothing of
//! it is running: it cannot poll, it cannot wait, it does not exist. So a
//! worker that finishes while the parent is idle reaches nobody, and a
//! delegated plan stops silently the moment the person stops typing.
//!
//! The scheduler decides when the daemon should start a fresh parent turn.
//!
//! # Every wake names a milestone
//!
//! There is no periodic check-in. A wake is only ever caused by something
//! that actually happened and that the orchestrator can act on:
//!
//! ```text
//! a worker finished        -> report / terminal entry in the mailbox
//! a worker failed          -> terminal entry in the mailbox
//! a worker asked something -> question entry in the mailbox
//! a worker stalled         -> no activity for WORKER_STALL_AFTER_MS
//! ```
//!
//! A timer that fires to say "nothing new" is noise, and an orchestrator
//! woken for nothing still costs a turn. Stalling is included precisely
//! because it is *not* nothing: a worker that dies without settling writes no
//! mailbox entry at all, so silence past a threshold is itself the event.
//!
//! Everything here is a pure function of caller-supplied facts: no clock, no
//! storage, no I/O. The daemon gathers the inputs and performs the effect.

/// How long a burst of milestones is gathered before one wake is sent.
///
/// Measured from the *first* unbriefed event, not the most recent, so a
/// steady stream of activity cannot postpone the wake indefinitely. Three
/// workers finishing seconds apart produce one turn describing all three.
pub const WAKE_DEBOUNCE_MS: i64 = 20_000;

/// Minimum silence between any two wakes.
///
/// Distinct from the debounce: that groups one burst, this separates two of
/// them. Without it, a burst arriving just after a wake would ping again
/// immediately and the orchestrator would be interrupted in a way a person
/// watching the tab would find frantic.
pub const WAKE_COOLDOWN_MS: i64 = 45_000;

/// How long a running worker may be silent before that silence is itself
/// treated as an actionable milestone.
///
/// Deliberately far longer than the two minutes after which the UI labels a
/// worker `quiet`. A person glancing at a tab wants to know early; waking an
/// orchestrator is expensive, so it waits until silence is genuinely
/// suspicious rather than merely uninformative.
pub const WORKER_STALL_AFTER_MS: i64 = 15 * 60 * 1000;

/// Autonomous wakes allowed before a person must approve continuing.
///
/// A ceiling on unattended progress, not a rate. Reaching it pauses the run
/// and asks, because fifteen consecutive machine-initiated steps with no
/// human involvement is the point where a loop and real progress become
/// indistinguishable from the outside.
pub const MAX_AUTONOMOUS_WAKES: i64 = 15;

/// Provisional personal-root profile, measured by the Phase 0 provider gate.
pub const PERSONAL_WAKE_DEBOUNCE_MS: i64 = 2_000;
pub const PERSONAL_WAKE_COOLDOWN_MS: i64 = 5_000;
pub const PERSONAL_MAX_AUTONOMOUS_WAKES: i64 = 15;
/// Whether the parent conversation can accept a turn right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParentAvailability {
    /// Idle and bound: a turn can be started.
    Ready,
    /// Mid-turn. It will see its own mail by polling; interrupting a live
    /// turn is how transcripts get corrupted.
    Busy,
    /// Blocked on a person, failed, closed, or not yet created. Waking it
    /// would not help and may not be possible.
    Unavailable,
}

/// Why a wake is being skipped. Recorded rather than discarded, because
/// "nothing happened" is the hardest orchestration bug to diagnose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeSkip {
    /// No live workers, no queued requests, and no unread mail. A dormant run
    /// must never be woken, or a finished plan would tick forever.
    NothingOutstanding,
    ParentBusy,
    ParentUnavailable,
    /// Inside the cooldown that separates two wakes.
    CoolingDown,
    /// A burst is still being gathered into one wake.
    Debouncing,
    /// Nothing has happened that the orchestrator could act on.
    NoMilestone,
    /// Autonomous progress is paused until a person continues the run.
    AwaitingHuman,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeReason {
    /// The parent conversation disappeared while durable Run state remains.
    /// A scheduler caller must create a replacement conversation and compare-
    /// and-set the Run onto it before dispatching a turn.
    ParentGone,
    /// A worker finished, failed, or asked a question.
    Milestone,
    /// A running worker has been silent long enough to need attention.
    StalledWorker,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeDecision {
    Skip(WakeSkip),
    Wake(WakeReason),
}

/// Everything the decision depends on, gathered by the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WakeInputs {
    pub parent: ParentAvailability,
    /// A formerly seated parent was deleted or closed. This is separate from
    /// availability so an unavailable-but-recoverable parent is never reseated.
    pub parent_gone: bool,
    /// Unacknowledged mailbox entries across the run right now.
    pub pending_mail: i64,
    /// What `pending_mail` was when this parent was last woken.
    pub pending_mail_at_last_wake: i64,
    /// When the oldest unacknowledged mailbox entry arrived, if any. The
    /// debounce is measured from here so one burst yields one wake.
    pub oldest_unread_mail_at_ms: Option<i64>,
    /// Running workers whose silence has passed [`WORKER_STALL_AFTER_MS`].
    pub stalled_workers: i64,
    /// What `stalled_workers` was when this parent was last woken.
    pub stalled_workers_at_last_wake: i64,
    /// Live workers, queued requests, or unread mail: anything that could
    /// still produce a result.
    pub has_outstanding_work: bool,
    pub last_wake_at_ms: i64,
    /// Autonomous wakes since the run started or a person last continued it.
    pub autonomous_wakes: i64,
    pub now_ms: i64,
}

impl WakeInputs {
    fn since_last_wake_ms(&self) -> i64 {
        self.now_ms.saturating_sub(self.last_wake_at_ms).max(0)
    }

    /// Whether the oldest unbriefed milestone has waited out the debounce.
    ///
    /// No unread mail means nothing is being gathered, so there is nothing to
    /// wait for and the answer is false rather than true.
    fn burst_is_settled(&self, debounce_ms: i64) -> bool {
        self.oldest_unread_mail_at_ms
            .is_some_and(|arrived| self.now_ms.saturating_sub(arrived).max(0) >= debounce_ms)
    }

    fn has_new_mail(&self) -> bool {
        self.pending_mail > self.pending_mail_at_last_wake
    }

    fn has_new_stall(&self) -> bool {
        self.stalled_workers > self.stalled_workers_at_last_wake
    }
}

/// Decide whether to start a parent turn now.
///
/// Check order encodes precedence: correctness bounds (is there anything to
/// say, can the parent hear it) come before the human gate, which comes
/// before pacing, which comes before the triggers themselves.
pub fn decide(inputs: &WakeInputs) -> WakeDecision {
    decide_with_pacing(
        inputs,
        WAKE_DEBOUNCE_MS,
        WAKE_COOLDOWN_MS,
        MAX_AUTONOMOUS_WAKES,
    )
}

pub fn decide_personal(inputs: &WakeInputs) -> WakeDecision {
    decide_with_pacing(
        inputs,
        PERSONAL_WAKE_DEBOUNCE_MS,
        PERSONAL_WAKE_COOLDOWN_MS,
        PERSONAL_MAX_AUTONOMOUS_WAKES,
    )
}

fn decide_with_pacing(
    inputs: &WakeInputs,
    debounce_ms: i64,
    cooldown_ms: i64,
    cap: i64,
) -> WakeDecision {
    if !inputs.has_outstanding_work {
        return WakeDecision::Skip(WakeSkip::NothingOutstanding);
    }

    // Re-seating is still autonomous progress. The ceiling must apply before
    // choosing it or repeated conversation loss could run forever.
    if inputs.autonomous_wakes >= cap {
        return WakeDecision::Skip(WakeSkip::AwaitingHuman);
    }

    // A durable Run can outlive its conversation. This is deliberately ahead
    // of normal availability and pacing: an unavailable parent must be
    // replaced, rather than being treated as a parent that might recover.
    if inputs.parent_gone {
        return WakeDecision::Wake(WakeReason::ParentGone);
    }

    match inputs.parent {
        ParentAvailability::Busy => return WakeDecision::Skip(WakeSkip::ParentBusy),
        ParentAvailability::Unavailable => {
            return WakeDecision::Skip(WakeSkip::ParentUnavailable);
        }
        ParentAvailability::Ready => {}
    }
    if inputs.since_last_wake_ms() < cooldown_ms {
        return WakeDecision::Skip(WakeSkip::CoolingDown);
    }

    // A stall is already proven by elapsed silence, so it is not debounced
    // again. New mail is, so that a burst becomes one turn.
    if inputs.has_new_stall() {
        return WakeDecision::Wake(WakeReason::StalledWorker);
    }
    if inputs.has_new_mail() {
        return if inputs.burst_is_settled(debounce_ms) {
            WakeDecision::Wake(WakeReason::Milestone)
        } else {
            WakeDecision::Skip(WakeSkip::Debouncing)
        };
    }
    WakeDecision::Skip(WakeSkip::NoMilestone)
}

/// Counts used to phrase a briefing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WakeCounts {
    pub settled: i64,
    pub needs_parent: i64,
    pub working: i64,
    pub queued: i64,
    pub pending_mail: i64,
    pub stalled: i64,
}

/// The message that starts the parent's turn.
///
/// A bounded durable update follows this summary when there is mail to show.
///
/// A sandboxed parent cannot rely on shell commands to inspect workers.
/// The daemon therefore supplies the actual worker update in the parent turn.
/// The short summary here prevents a repeated delivery from growing the
/// conversation without bound.
pub fn briefing(counts: &WakeCounts, reason: WakeReason) -> String {
    let mut parts = Vec::new();
    if counts.settled > 0 {
        parts.push(format!("{} finished", counts.settled));
    }
    if counts.needs_parent > 0 {
        parts.push(format!("{} waiting on you", counts.needs_parent));
    }
    if counts.working > 0 {
        parts.push(format!("{} still working", counts.working));
    }
    if counts.queued > 0 {
        parts.push(format!("{} queued", counts.queued));
    }
    let summary = if parts.is_empty() {
        "No worker has changed state.".to_string()
    } else {
        format!("Workers: {}.", parts.join(", "))
    };
    let opening = match reason {
        WakeReason::ParentGone => "The previous conversation is no longer available.",
        WakeReason::Milestone => "Delegated work reached a milestone.",
        WakeReason::StalledWorker => "A delegated worker has gone quiet for longer than expected.",
    };
    let action = match reason {
        WakeReason::ParentGone => {
            "Read the durable Loop files and current worker state, then continue from the last recorded step."
        }
        WakeReason::Milestone => {
            "Review the worker updates below and continue the plan where you can."
        }
        WakeReason::StalledWorker => {
            "Review the quiet worker in Exec Console before retrying or stopping it."
        }
    };
    format!(
        "{opening}\n{summary}\n\n{action} If nothing needs you, say so briefly and take no action."
    )
}

#[cfg(test)]
#[rustfmt::skip]
mod tests;
