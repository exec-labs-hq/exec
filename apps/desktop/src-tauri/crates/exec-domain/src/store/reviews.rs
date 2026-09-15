//! The review coordinator's recovery journal.
//!
//! This module is deliberately small and deliberately not authoritative. The
//! plans service owns plan review batches, runs, and comments. What lives here
//! is only what a native process needs in order to finish, or clean up after,
//! work that its own process epoch started:
//!
//!   - which admissions were requested and whether they were answered,
//!   - which runs this process owns, where each writes its result, and
//!   - whether a validated terminal result is still waiting for delivery.
//!
//! Nothing here holds a prompt, a source path, a patch, raw harness output, a
//! transcript, or a comment body. A journal that carried those would become a
//! second, unowned copy of review content, and the copy would be the one that
//! leaked.

mod admissions;
mod cleanup;
mod consent;
mod plan_journal;
mod rows;
mod run_journal;
#[cfg(test)]
mod test_support;
mod types;
mod workspace_admission;
mod workspace_lifecycle;
mod workspace_queries;
mod workspace_runs;
mod workspace_support;

#[cfg(test)]
mod tests;

#[cfg(test)]
use types::RETAINED_BATCHES_PER_WORKTREE;

#[allow(unused_imports)]
pub use types::{
    AdmissionClaim, AdmissionPhase, AdmissionRecord, PlanSettlementIdentity, ReviewScope,
    RunRecord, WorkspaceCleanupRecord, WorkspaceReviewAdmission, WorkspaceReviewBatch,
    WorkspaceReviewComment, WorkspaceReviewCommentInput, WorkspaceReviewRun,
};
