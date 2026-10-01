use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

pub mod artifacts;
pub use artifacts::ItemArtifactSummary;
pub mod backup;
pub mod conversations;
pub mod data_collection;
pub mod goals;
pub mod integrity;
pub mod ledger;
pub mod lifecycle;
pub mod memory_outbox;
pub use memory_outbox::{MemoryOutboxRecord, MemoryRepositoryScope, MEMORY_OUTBOX_COMPLETION_HINT};
pub mod migrations;
pub mod notifications;
pub mod orchestration;
pub mod reviews;
pub mod root;
pub mod tasks;

pub use root::open_error::StoreOpenError;
pub use root::usage_types::{
    ModelProfile, NewRealtimeSession, NewUsageEvent, PendingUsageEvent, UsageBatch,
};
pub(crate) use root::workspace_types::{ManagedWorktreePath, RelocatableArtifact};
pub use root::workspace_types::{
    Repository, StoredTerminalAgent, Thread, ThreadKind, WorkspaceStore,
};
pub use root::PublicUser;

use root::errors::{db_error, parented_db_error};
use root::rows::{repository_from_row, thread_from_row};

/// The active execution host is the sole SQLite writer. A mutex gives callers a
/// small, explicit serialization point while WAL keeps read transactions cheap.
pub struct Store {
    connection: Mutex<Connection>,
}

/// The fixed result name is persisted in the review-operation journal.
///
/// Keeping it beside that durable schema lets review delivery change its
/// implementation without making the database depend on a delivery module.
pub const WORKSPACE_REVIEW_RESULT_FILE: &str = "review-result.json";

#[cfg(any(test, feature = "test-support"))]
pub mod test_support;

#[cfg(test)]
pub(crate) mod tests;

#[cfg(test)]
mod no_legacy_surface_tests;
