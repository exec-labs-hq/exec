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
mod plan_batch;
mod plan_run;
mod plan_settlement;
mod query;
mod recovery;
mod recovery_cleanup;
mod recovery_plan;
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
use std::{future::Future, pin::Pin};

use crate::cloud_api::CloudGateway;
use crate::cloud_api::Request;
use crate::event_sink::{EventSink, NullEventSink};
use crate::paths::PrivateRoots;

use common::*;
use lifecycle::*;
use plan_batch::*;
use plan_run::*;
use plan_settlement::*;
use recovery_cleanup::*;
use recovery_plan::*;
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
    LiveRun, PlanRunContext, ReviewAdmissionAccepted, ReviewChanged, ReviewOperationStatus,
    ReviewReason, ReviewerSelection, WorkspaceAdmissionRequest, WorkspaceReviewFindingView,
    WorkspaceRunContext,
};

pub use account_lifecycle::{
    reconcile_for_user, release_repository_reviews, stop_reviews_for_user,
};
pub use lifecycle::stop_runs;
pub use operations::{
    start_plan_review, start_workspace_review, PlanReviewStartRequest, WorkspaceReviewStartRequest,
};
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
/// The host retains only authenticated cloud delivery, outbound event delivery,
/// and the app-private location for short-lived captured source.
#[derive(Clone)]
pub struct ReviewCapabilities {
    pub cloud: Arc<dyn CloudGateway>,
    pub events: Arc<dyn EventSink>,
    pub private_roots: PrivateRoots,
}

impl ReviewCapabilities {
    /// Test-only or disconnected construction. Production callers provide a
    /// host gateway that obtains credentials immediately before each request.
    pub fn detached(private_roots: PrivateRoots) -> Self {
        Self {
            cloud: Arc::new(NoReviewCloud),
            events: Arc::new(NullEventSink),
            private_roots,
        }
    }
}

struct NoReviewCloud;

impl CloudGateway for NoReviewCloud {
    fn send_bytes<'a>(
        &'a self,
        _: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async {
            Err(ServiceError::new(
                "cloud_unavailable",
                "Couldn't load your workspace. Try again.",
                true,
            ))
        })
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
