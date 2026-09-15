/// The first release's fixed budgets, from the Technical PRD.
///
/// They are constants rather than settings because every one of them protects a
/// person's disk or a provider's context window, and neither is something to
/// let a caller opt out of.
/// Changed paths between the merge base and the captured tree.
pub const CHANGED_PATHS: usize = 2_000;
/// Materialized source per run.
pub const SOURCE_BYTES: u64 = 512 * 1024 * 1024;
/// One exported file.
pub const FILE_BYTES: u64 = 32 * 1024 * 1024;
/// The binary-safe change patch.
pub const PATCH_BYTES: usize = 32 * 1024 * 1024;
/// Logical bytes one batch may materialize across all of its reviewers.
pub const BATCH_BYTES: u64 = 1_536 * 1024 * 1024;
/// Logical bytes the whole managed review root may hold.
pub const ROOT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
