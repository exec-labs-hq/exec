//! Opaque state passed through the daemon while a classifier request runs.

use std::collections::BTreeMap;

use exec_memory_protocol::{Actor, MemoryDraft, SimilarMemory, StepState, Via};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct CacheContext {
    pub cache_key: String,
    pub rubric_id: String,
    pub rubric_hash: String,
    pub resolved_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub(super) enum PendingStage {
    Intake,
    Relation {
        target_id: String,
        expected_revision: u32,
        rerun_after_change: bool,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct PendingIntake {
    #[serde(default)]
    pub context: Option<exec_memory_protocol::CheckedWrite>,
    #[serde(default)]
    pub request_hash: Option<String>,
    pub stage: PendingStage,
    pub draft: MemoryDraft,
    pub actor: Actor,
    pub via: Via,
    pub suspects: Vec<SimilarMemory>,
    /// Revisions are deliberately kept outside the classifier card contract.
    /// They let memoryd detect a changed target before it applies an answer.
    pub revisions: BTreeMap<String, u32>,
    pub known_labels: Vec<String>,
    pub cache: CacheContext,
}

impl PendingIntake {
    pub fn into_step_state(self) -> Option<StepState> {
        let state = StepState(serde_json::to_value(self).ok()?);
        state.within_limit().then_some(state)
    }

    pub fn from_step_state(state: StepState) -> Option<Self> {
        state
            .within_limit()
            .then(|| serde_json::from_value(state.0).ok())
            .flatten()
    }
}
