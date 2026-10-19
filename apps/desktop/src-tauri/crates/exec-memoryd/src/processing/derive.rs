//! The single rule set that turns stored facts into one chat's processing state.
//! It reads no database, so every rule can be checked directly.
use exec_memory_protocol::{ChatProcessing, ChatProcessingState, ProcessingStage, Progress};
use serde_json::Value;

use super::result::summarize;
use crate::curation::holds::{HoldKind, UNCONFIRMED};

/// Needs the person to act before processing can continue.
const NEEDS_PERSON: [&str; 8] = [
    "sign_in",
    "no_writer",
    "writer_not_installed",
    "writer_disabled",
    "writer_signed_out",
    "writer_no_credits",
    "writer_unsupported",
    "writer_account_changed",
];

/// Everything else the UI has plain language for. Anything not listed is
/// withheld, because stored diagnostics can contain text from a model.
const OTHER_REASONS: [&str; 7] = [
    "connection",
    "lesson_limit",
    "writer_timed_out",
    "writer_unavailable",
    "bad_output",
    UNCONFIRMED,
    "invalid_curation_stage",
];

#[derive(Debug, Clone)]
pub struct JobFacts {
    pub status: String,
    pub stage: Option<String>,
    pub completed_units: Option<i64>,
    pub total_units: Option<i64>,
    pub blocked_reason: Option<String>,
    pub diagnostic_code: Option<String>,
    pub not_before: i64,
}

#[derive(Debug, Clone)]
pub struct HoldFacts {
    pub kind: HoldKind,
    pub code: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ChatFacts {
    pub trajectory_id: String,
    pub judged_at: Option<i64>,
    pub judgement: Option<Value>,
    pub last_event_at: Option<i64>,
    pub hold: Option<HoldFacts>,
    /// The chat's one unfinished attempt, if any.
    pub job: Option<JobFacts>,
}

/// First match wins: a running attempt outranks a hold, which outranks a result.
/// A chat with none of those is waiting for the automatic schedule, which picks up
/// every chat once it has been quiet for a while, so there is no "not processed" state.
pub fn derive(facts: &ChatFacts, now: i64) -> ChatProcessing {
    let base = ChatProcessing {
        trajectory_id: facts.trajectory_id.clone(),
        state: ChatProcessingState::Waiting,
        stage: None,
        progress: None,
        reason: None,
        next_try_at: None,
        can_process: true,
        can_skip: false,
        result: None,
        new_activity: false,
    };
    if let Some(job) = &facts.job {
        return active(base, job, now);
    }
    if let Some(hold) = &facts.hold {
        return held(base, hold);
    }
    match facts.judged_at {
        Some(judged_at) => ChatProcessing {
            state: ChatProcessingState::Done,
            result: facts
                .judgement
                .as_ref()
                .map(|judgement| summarize(judgement, judged_at)),
            new_activity: facts.last_event_at.is_some_and(|last| last > judged_at),
            ..base
        },
        None => ChatProcessing {
            can_skip: true,
            ..base
        },
    }
}

fn active(base: ChatProcessing, job: &JobFacts, now: i64) -> ChatProcessing {
    // Between two stages a running attempt is briefly queued again with its stage set.
    let between_stages = job.status == "queued" && job.stage.is_some() && job.not_before <= now;
    if between_stages || matches!(job.status.as_str(), "leased" | "running") {
        return ChatProcessing {
            state: ChatProcessingState::Processing,
            stage: Some(stage(job.stage.as_deref())),
            progress: progress(job),
            can_process: false,
            can_skip: true,
            ..base
        };
    }
    let reason = known(
        job.blocked_reason
            .as_deref()
            .or(job.diagnostic_code.as_deref()),
    );
    let needs_person = job.status == "blocked"
        && reason
            .as_deref()
            .is_some_and(|code| NEEDS_PERSON.contains(&code));
    let waiting_on_clock = job.not_before > now;
    ChatProcessing {
        state: if needs_person {
            ChatProcessingState::NeedsYou
        } else {
            ChatProcessingState::Waiting
        },
        next_try_at: waiting_on_clock.then_some(job.not_before),
        can_process: needs_person || waiting_on_clock,
        can_skip: true,
        reason,
        ..base
    }
}

fn held(base: ChatProcessing, hold: &HoldFacts) -> ChatProcessing {
    let protected = hold.code.as_deref() == Some(UNCONFIRMED);
    match hold.kind {
        HoldKind::Failed => ChatProcessing {
            state: ChatProcessingState::CouldntFinish,
            reason: known(hold.code.as_deref()),
            can_process: !protected,
            can_skip: true,
            ..base
        },
        HoldKind::Skipped => ChatProcessing {
            state: ChatProcessingState::Skipped,
            reason: protected.then(|| UNCONFIRMED.to_string()),
            can_process: !protected,
            ..base
        },
    }
}

fn stage(value: Option<&str>) -> ProcessingStage {
    match value {
        Some("l4") => ProcessingStage::Writing,
        Some("l5") => ProcessingStage::Comparing,
        _ => ProcessingStage::Checking,
    }
}

fn progress(job: &JobFacts) -> Option<Progress> {
    Some(Progress {
        done: job.completed_units?.max(0) as usize,
        total: job.total_units?.max(0) as usize,
    })
}

fn known(code: Option<&str>) -> Option<String> {
    code.filter(|code| NEEDS_PERSON.contains(code) || OTHER_REASONS.contains(code))
        .map(str::to_string)
}
