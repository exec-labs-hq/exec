//! The `.exec/` disk projector: disk is the authoritative content store.
//!
//! Confirm is disk-FIRST, then index. A publish writes an immutable revision
//! directory, atomically swaps a tiny `current.json` pointer at it, materializes
//! the mutable progress area, and only then asks the cloud to index the snapshot
//! it can already read on disk. If indexing fails the bytes are still correct on
//! disk, and `exec_reindex` retries idempotently (the server dedupes by the
//! client-reserved revision id) without ever writing a second revision.
//!
//! Reliability rules honored here:
//! - The revision directory is IMMUTABLE. Reconfirm writes a NEW revision and
//!   swaps the pointer; a rename over a non-empty directory (not atomic on APFS)
//!   never happens.
//! - The pointer swap is a rename over a small regular file, which IS atomic.
//! - Task check-offs live in the separate MUTABLE progress area, so they are
//!   never part of the hashed snapshot and never look like plan drift.
//! - Every renderer-supplied path is validated against the user's registered
//!   repository roots, so a plan can never write outside a real worktree.

pub mod current_task;
pub mod file_channel;
pub mod goal;

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::cloud_api::plans::AIReviewCommentPayload;
use crate::fs::ensure_registered_path;
use crate::reliability::ServiceError;
use crate::store::{Store, Thread};

mod types;
pub use types::*;
pub use types::{
    AIProposalResult, AIReviewPreparation, PlanContentDriftResult,
    PlanImplementationWorktreeResult, PlanWorktreeBindingResult, PublishDocument, PublishResult,
    PublishSubPlan, ScaffoldResult, WorkingPlanReadResult, WorkingPlanResult, WorktreePlanResult,
};

mod errors;
pub use errors::*;
mod atomic_files;
pub use atomic_files::*;
mod workspace_files;
pub use workspace_files::*;
mod scaffold;
pub use scaffold::scaffold_repository;
mod revision;
pub use revision::*;
mod authorization;
pub use authorization::*;
mod review_validation;
pub use review_validation::*;
mod review_output;
pub use review_output::{
    discard_foreign_plan_review_outputs, discard_plan_review_output, prepare_plan_review_output,
    read_plan_review_output, registered_plan_root, PlanReviewExpectation,
};
mod current;
pub use current::*;

#[cfg(test)]
mod tests;
