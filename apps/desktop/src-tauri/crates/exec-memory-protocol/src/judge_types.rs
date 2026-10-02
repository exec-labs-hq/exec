//! Types for classifier and lesson-writer requests.
//!
//! memoryd builds a request and interprets the answer. exec-daemon only
//! executes it, so this crate is the contract between the two processes.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::draft::RawDraft;
use crate::outcomes::{AgentDecision, SimilarMemory};

/// One typed question. The three shapes match the inference gateway's decisions contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum QuestionSpec {
    /// The probability that a condition holds. Criteria describe true and false.
    Noul {
        instructions: String,
        criteria: Option<(String, String)>,
    },
    /// Pick one of 2 to 32 labels. The value is an optional description.
    Choice {
        instructions: String,
        labels: BTreeMap<String, Option<String>>,
    },
    /// Place the state on an ordered scale of 2 to 10 levels.
    Score {
        instructions: String,
        levels: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JudgeRequest {
    pub rubric_id: String,
    pub rubric_hash: String,
    /// Target currently behind the stable `decide` alias. memoryd receives it
    /// from the daemon so cached answers never survive an alias retarget.
    pub resolved_model: String,
    /// `sha256(rubric_id | rubric_hash | resolved_model | state | questions)`.
    pub cache_key: String,
    pub state: serde_json::Value,
    pub questions: Vec<(String, QuestionSpec)>,
}

/// A typed answer. Which fields are set depends on the question type.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Answer {
    pub choice: Option<String>,
    pub noul: Option<f64>,
    pub score: Option<f64>,
    pub confidence: Option<f64>,
    #[serde(default)]
    pub probabilities: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JudgeAnswers {
    pub model: String,
    pub answers: BTreeMap<String, Answer>,
    pub cost_usd: Option<String>,
}

/// Why the executor could not answer. The daily budget is memoryd's concern, not the executor's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "error", content = "detail", rename_all = "snake_case")]
pub enum JudgeError {
    Unavailable,
    Timeout,
    RateLimited,
    SignedOut,
    Invalid(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WriterCandidate {
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
}

/// What the lesson writer receives. `story` and `similar` are already redacted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WriterRequest {
    pub job_id: String,
    pub story: serde_json::Value,
    pub similar: Vec<SimilarMemory>,
    pub route: Vec<WriterCandidate>,
}

/// The writer's parsed answer. `lesson` is `None` when nothing is worth keeping.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DraftedLesson {
    pub lesson: Option<RawDraft>,
    pub evidence_event_ids: Vec<String>,
    pub decision: Option<AgentDecision>,
    pub reason: String,
    pub writer_harness_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "error", content = "detail", rename_all = "snake_case")]
pub enum WriterError {
    /// The chosen coding agent could not produce an answer. The reason is a
    /// closed set so the Memory page can show a short, specific label.
    Unavailable(WriterUnavailable),
    NoRoute,
    BadOutput(String),
}

/// Why a lesson writer could not run. Stored as `code()` on the queue job and
/// mapped to short copy by the UI, so a code never changes meaning.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WriterUnavailable {
    NotInstalled,
    Disabled,
    SignedOut,
    NoCredits,
    TimedOut,
    /// The agent started and failed for a reason Exec cannot name.
    #[default]
    Failed,
    /// The agent has no reviewed way to answer one prompt and exit.
    Unsupported,
    /// The person signed out or switched account while the writer ran.
    AccountChanged,
}

impl WriterUnavailable {
    /// Queue `blocked_reason` for this failure.
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotInstalled => "writer_not_installed",
            Self::Disabled => "writer_disabled",
            Self::SignedOut => "writer_signed_out",
            Self::NoCredits => "writer_no_credits",
            Self::TimedOut => "writer_timed_out",
            Self::Failed => "writer_unavailable",
            Self::Unsupported => "writer_unsupported",
            Self::AccountChanged => "writer_account_changed",
        }
    }

    /// Inverse of `code()`; `None` for any other stored reason.
    pub fn from_code(code: &str) -> Option<Self> {
        [
            Self::NotInstalled,
            Self::Disabled,
            Self::SignedOut,
            Self::NoCredits,
            Self::TimedOut,
            Self::Failed,
            Self::Unsupported,
            Self::AccountChanged,
        ]
        .into_iter()
        .find(|reason| reason.code() == code)
    }
}
