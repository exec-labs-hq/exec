//! Open semantic content blocks over a closed, validated storage union.
//!
//! Vendor semantic types and relations remain open text.
//! The focused modules below retain authority over bytes, targets, and
//! monotonic revisions while this facade preserves the ledger-facing API.

mod artifacts;
mod mutation;
mod persistence;
mod projection;
mod store_ops;
mod types;
mod validation;

pub(super) use artifacts::synchronize_artifact_links;
pub(crate) use mutation::finalize_pending_block_in_transaction;
pub(super) use mutation::upsert_content_block_in_transaction;
pub(super) use projection::attach_content_blocks;
#[allow(unused_imports)]
pub(crate) use types::{BlockUpsertResult, LedgerContentBlockStorage};
pub use types::{ContentBlockMutation, ContentBlockStorage, LedgerContentBlock, SafeTarget};
