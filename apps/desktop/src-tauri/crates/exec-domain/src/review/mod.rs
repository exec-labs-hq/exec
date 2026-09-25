//! Portable review input capture and validation.

pub mod capture;
pub mod output;
pub mod secrets;
pub mod support;
pub mod types;

mod account_lifecycle;
mod common;
mod lifecycle;
mod operations;
mod query;
mod recovery;
mod recovery_cleanup;
mod recovery_settled;
mod recovery_workspace;
mod registry;
mod turn_wait;
mod workspace_batch;
mod workspace_cleanup;
mod workspace_prompt;
mod workspace_run;
mod workspace_settlement;
mod worktree_release;

use std::sync::Arc;
use crate::event_sink::{EventSink, NullEventSink};
use crate::paths::PrivateRoots;

use common::*;
use lifecycle::*;
use recovery_cleanup::*;
use recovery_settled::*;
use recovery_workspace::*;
use support::*;
use turn_wait::*;
use workspace_batch::*;
use workspace_cleanup::*;
use workspace_prompt::*;
use workspace_run::*;
use workspace_settlement::*;

pub use registry::ReviewCoordinator;
pub use types::{
    LiveRun, ReviewAdmissionAccepted, ReviewChanged, ReviewOperationStatus,
    ReviewReason, ReviewerSelection, WorkspaceAdmissionRequest, WorkspaceReviewFindingView,
    WorkspaceRunContext,
};

pub use account_lifecycle::{
    reconcile_for_user, release_repository_reviews, stop_reviews_for_user,
};
pub use lifecycle::stop_runs;
pub use operations::{start_workspace_review, WorkspaceReviewStartRequest};
pub use query::{
    consented_providers, current_workspace_tree, grant_provider_consent, list_workspace_batches,
    operation_status, revoke_provider_consent, secret_shaped_paths, workspace_comments,
    workspace_finding_view,
};
pub use recovery::reconcile;
pub use worktree_release::release_worktree_reviews;

/// Maximum independent reviewers admitted in one review batch.
///
/// This bound belongs to review input allocation, not to a desktop command.
pub const MAX_REVIEWERS: usize = 3;

/// Explicit host services required by durable review orchestration.
///
/// Review owns all state transitions, capture, session control, and cleanup.
/// The host retains event delivery and the app-private location for short-lived
/// captured source.
#[derive(Clone)]
pub struct ReviewCapabilities {
    pub events: Arc<dyn EventSink>,
    pub private_roots: PrivateRoots,
}

impl ReviewCapabilities {
    /// Test-only or disconnected construction.
    pub fn detached(private_roots: PrivateRoots) -> Self {
        Self {
            events: Arc::new(NullEventSink),
            private_roots,
        }
    }
}

const REVIEW_EVENT: &str = "review:changed";
const WORKTREE_RELEASE_DEADLINE: Duration = Duration::from_secs(20);
const WORKTREE_RELEASE_POLL: Duration = Duration::from_millis(100);
const RUN_DEADLINE: Duration = Duration::from_secs(10 * 60);
const REVIEW_CONSENT_VERSION: i64 = 1;
const MAX_BATCH_COMMENTS: usize = 200;

fn emit_review(events: &dyn EventSink, changed: ReviewChanged) {
    emit(events, EventScope::Everyone, REVIEW_EVENT, changed);
}

#[cfg(test)]
mod tests;
