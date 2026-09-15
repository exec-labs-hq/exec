//! Immutable Git-tree capture and review-input operations.

pub mod capture;
pub mod export;
pub mod range;
pub mod tree;

/// Tree listings and patches are far larger than ordinary status output. The
/// ceiling is the review patch budget from the Technical PRD; anything beyond
/// it is refused as an oversized input rather than silently truncated.
pub const REVIEW_OUTPUT_LIMIT: usize = 32 * 1024 * 1024;
