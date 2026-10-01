//! Step results: memoryd decides, exec-daemon executes what memoryd asks for.

use serde::{Deserialize, Serialize};

use crate::judge_types::{
    DraftedLesson, JudgeAnswers, JudgeError, JudgeRequest, WriterError, WriterRequest,
};
use crate::outcomes::RememberOutcome;
use crate::responses::MemorySearchPage;

/// Opaque state a step carries. The daemon echoes it back untouched, so memoryd
/// stays stateless per request. At most `MAX_STATE_BYTES`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StepState(pub serde_json::Value);

pub const MAX_STATE_BYTES: usize = 32 * 1024;

impl StepState {
    pub fn within_limit(&self) -> bool {
        serde_json::to_vec(&self.0)
            .map(|b| b.len() <= MAX_STATE_BYTES)
            .unwrap_or(false)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum IntakeStep {
    Done {
        outcome: RememberOutcome,
    },
    NeedsJudge {
        state: StepState,
        request: JudgeRequest,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum SearchStep {
    Done {
        page: MemorySearchPage,
    },
    NeedsRerank {
        state: StepState,
        request: JudgeRequest,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    L1,
    L2,
    L3,
    L4,
    L5,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum CurationStep {
    Idle {
        retry_in_ms: u64,
    },
    Judge {
        job_id: String,
        stage: Stage,
        report_token: String,
        request: JudgeRequest,
    },
    Write {
        job_id: String,
        report_token: String,
        request: WriterRequest,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "result", rename_all = "snake_case")]
pub enum StageResult {
    Judge(Result<JudgeAnswers, JudgeError>),
    Write(Result<DraftedLesson, WriterError>),
}
