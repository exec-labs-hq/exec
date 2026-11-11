use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

pub mod artifacts;
pub use artifacts::ItemArtifactSummary;
pub mod backup;
pub mod checkouts;
pub mod child_gate;
pub mod conversations;
pub(crate) mod creation_requests;
pub mod data_collection;
pub mod integrity;
pub mod ledger;
pub mod lifecycle;
pub mod loops;
pub mod mcp_capabilities;
pub mod mcp_clients;
pub mod memory_outbox;
mod migration_sql;
pub mod runs;
pub mod sessions;
pub use memory_outbox::{MemoryOutboxRecord, MemoryRepositoryScope, MEMORY_OUTBOX_COMPLETION_HINT};
pub mod migrations;
pub mod notifications;
pub mod orchestration;
pub mod plans;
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
pub use root::{PublicUser, RepositoryUserNavigation, RepositoryVoiceAgent};

use root::errors::{db_error, parented_db_error};
use root::rows::{repository_from_row, thread_from_row};

/// The active execution host is the sole SQLite writer. A mutex gives callers a
/// small, explicit serialization point while WAL keeps read transactions cheap.
pub struct Store {
    connection: Mutex<Connection>,
    /// The database file, for read-only work that must never queue behind a write. `None` in memory.
    path: Option<std::path::PathBuf>,
    closed: std::sync::atomic::AtomicBool,
}

#[cfg(any(test, feature = "test-support"))]
pub mod test_support;

#[cfg(test)]
pub(crate) mod tests;

#[cfg(test)]
mod architecture_boundaries_tests;
#[cfg(test)]
mod no_legacy_surface_tests;

#[cfg(test)]
mod shutdown_tests;
