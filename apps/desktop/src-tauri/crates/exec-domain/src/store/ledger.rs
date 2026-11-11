//! The durable worktree conversation ledger.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L1, L2).
//! Technical PRD: `planning/technical-prds/2026-07-30-worktree-conversation-ledger.md`.
//! Decision: `planning/decisions/2026-07-30-ledger-projection-strategy.md`.
//!
//! Schema lives in `migrations::MIGRATION_V1`. This module owns the *only*
//! sanctioned write path into it. Nothing outside here may insert a
//! `conversation_items` row, because the invariants that make the ledger
//! trustworthy only hold when one transaction does all of the work together.
//!
//! The Harness Host never writes SQLite. It emits bounded, redacted events; this
//! module decides what becomes durable. Anything larger than the limits below is
//! rejected rather than silently truncated, because a half-stored transcript is
//! worse than a caller that has to spill to the artifact store.
#![allow(dead_code)]

pub(crate) use super::Store;
pub use crate::harness_host::protocol::{
    HarnessContentBlockStorageV1, HarnessEvent, HarnessEventEnvelope, HarnessSafeTarget,
    ItemUpsertEvent, TurnEventStatus,
};
pub(crate) use rusqlite::{
    params, Connection, OptionalExtension, Transaction, TransactionBehavior,
};

mod attachments;
mod binding_rows;
mod bindings;
pub(crate) mod content_blocks;
mod conversations;
mod creation_requests;
mod current_item_insert;
mod current_item_upsert;
mod current_item_validation;
mod domain;
mod harness_event_outbox;
mod harness_events;
mod hash;
mod item_upserts;
mod items;
mod output;
mod personal_memory_intake;
mod personal_wake_reset;
mod protocol;
mod records;
mod requests;
mod restoration;
mod row_decode;
mod send_requests;
mod subagent_tasks;
mod timeline;
mod timeline_rows;
mod turn_admission;
mod turn_binding;
mod turns;
mod validation;
mod voice_digest;
mod voice_digest_model;

#[cfg(test)]
mod archived_history_tests;
#[cfg(test)]
mod harness_event_outbox_tests;
#[cfg(test)]
mod item_origin_tests;
#[cfg(test)]
mod personal_memory_intake_fixture;
#[cfg(test)]
mod personal_memory_intake_recovery_tests;
#[cfg(test)]
mod personal_memory_intake_root_attempt_tests;
#[cfg(test)]
mod personal_memory_intake_tests;
#[cfg(test)]
mod personal_wake_reset_tests;
#[cfg(test)]
mod reasoning_tests;
#[cfg(test)]
mod schema_contract_tests;
#[cfg(test)]
mod voice_digest_reader_tests;
#[cfg(test)]
mod voice_digest_scope_tests;
#[cfg(test)]
mod voice_digest_tests;
#[cfg(test)]
mod writer_tests;

pub use content_blocks::LedgerContentBlock;
#[cfg(test)]
use content_blocks::{BlockUpsertResult, LedgerContentBlockStorage};
pub use content_blocks::{ContentBlockMutation, ContentBlockStorage, SafeTarget};
pub use domain::*;
pub(crate) use harness_event_outbox::enqueue_harness_event_outbox;
pub(crate) use hash::content_hash;
pub use records::*;
pub use requests::*;
pub(crate) use send_requests::RequestedSendState;
pub use subagent_tasks::HarnessSubagentTask;
pub use voice_digest_model::{DigestPage, DigestQuery, DigestState, TaskDigest};

/// Largest user-visible text one item may hold. Beyond this the caller stores an
/// artifact and appends an `artifact_ref` item instead.
pub const MAX_TEXT_BYTES: usize = 64 * 1024;
/// Largest structured metadata payload one item may hold. `payload_json` is for
/// bounded, redacted metadata; raw tool output belongs in an artifact.
pub const MAX_PAYLOAD_BYTES: usize = 16 * 1024;
/// Canonical identities are transport metadata, not content bodies.
pub const MAX_CANONICAL_KEY_BYTES: usize = 1024;
/// Open semantic labels stay compact enough for indexes and diagnostics.
pub const MAX_SEMANTIC_LABEL_BYTES: usize = 256;

pub(crate) use attachments::*;
pub(crate) use binding_rows::*;
pub(crate) use current_item_insert::*;
pub(crate) use current_item_upsert::*;
pub(crate) use current_item_validation::*;
pub(crate) use output::*;
pub(crate) use protocol::*;
pub(crate) use row_decode::*;
pub(crate) use timeline_rows::*;
pub(crate) use turn_admission::*;
pub(crate) use turn_binding::*;
pub(crate) use validation::*;
