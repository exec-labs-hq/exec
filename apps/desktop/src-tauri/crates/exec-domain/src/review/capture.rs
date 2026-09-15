//! Turning a worktree into something an AI reviewer may safely be handed.
//!
//! [`crate::git`] owns the Git mechanics: staging into a temporary index,
//! naming a tree, exporting it, pinning it. This module owns the product
//! policy around them - what is too large, what is unsafe, what a reviewer is
//! given, and what is erased afterwards.
//!
//! ## What the separation does and does not promise
//!
//! A reviewer receives a plain directory of source files, a patch, and bounded
//! metadata. It receives no `.git`, no repository path, no worktree path, and
//! no Git handle, so nothing it is *given* points back at the person's
//! repository.
//!
//! That is input separation. It is not an operating-system sandbox. The harness
//! runs as the signed-in user with its ordinary tool access and may be able to
//! reach unrelated paths on its own. Every comment here is written on that
//! understanding, and no product copy may claim otherwise.

// This façade preserves the established capture API while bounded components
// isolate admission, export, cleanup, path safety, and capture orchestration.
mod admission;
mod budget;
mod capture_types;
mod cleanup;
mod export;
mod paths;
mod prepare;
mod safety;
#[cfg(test)]
mod tests;

pub use capture_types::{
    CaptureRefusal, PreparedWorkspaceReview, PreviousReview, PriorFinding,
    WorkspaceReviewCaptureRequest,
};
pub use cleanup::{discard_orphaned_exports, discard_workspace_review, scratch_directory};
pub use paths::{
    review_ref_name, run_source_directory, METADATA_FILE, PATCH_FILE, PREVIOUS_FINDINGS_FILE,
    SOURCE_DIRECTORY,
};
pub use prepare::prepare_workspace_review;

use admission::reclaim_space;
use capture_types::{ReviewInputChange, ReviewInputMetadata};
use export::{clone_directory, enforce_input_budgets, write_read_only};
use safety::verify_symlinks;
