//! Per-repository snapshots, built by merging Exec's own conversations with the
//! provider index.
//!
//! ## The merge is the product
//!
//! A row is a unit of work, not a file. One Exec conversation that switched
//! from Codex to Claude Code has two provider sessions underneath it, and
//! showing it twice - once per file, with two provider-authored titles - would
//! shred the person's own history into implementation artefacts. So rows are
//! joined on `(harness id, resume locator)`, which is a fact Exec already
//! records durably in `conversations.native_session_id`, and the Exec
//! conversation wins the join. Most providers use their session id as that
//! locator. Pi resumes by session-file path, so its transcript UUID remains
//! separate from the locator used for this join.
//!
//! That join is also what keeps this surface honest when a provider is missing.
//! An Exec conversation is listed because Exec owns it: no scan, no adapter, no
//! readable session file, and no surviving working copy is required. Replacing
//! the Conversations list with a projection that could lose those rows would
//! have been a data regression dressed as a feature.
//!
//! ## Why nothing here refreshes on a timer
//!
//! A snapshot is replaced only by an explicit refresh. Paging cursors are bound
//! to a generation, so a background rebuild would invalidate the cursor of
//! somebody who is mid-scroll and bounce them to the top of the list. The
//! renderer decides when a snapshot is old enough to refresh, and it does that
//! while the list is idle.

mod build;
mod finalize;
mod observability;
mod ordering;
mod pagination;
mod projection;
mod provider;
mod service;
mod types;
mod worktrees;

#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use pagination::{changed_page, page, uninitialized_page};
pub use service::AgentSessionCatalog;
pub use types::{ExecConversationRow, RefreshContext, Snapshot, SnapshotKey, ThreadRef};
