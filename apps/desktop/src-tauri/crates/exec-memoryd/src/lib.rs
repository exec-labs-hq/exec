//! Local agent memory daemon (exec-memoryd) core library.

pub mod config;
pub mod curation;
pub mod db;
pub mod fingerprint;
pub mod health;
pub mod ingest;
pub mod intake;
pub mod judge;
pub mod legacy_cleanup;
pub mod notes;
pub mod operations;
pub mod ownership;
pub mod parent_lifetime;
pub mod processing;
pub mod projects;
pub mod queue;
pub mod scope;
pub mod search;
pub mod server;
pub mod service;
pub mod shutdown;
pub mod socket_ownership;
pub mod sources;
pub mod switch;

pub use config::MemoryConfig;
pub use scope::resolve_memory_scope;
pub use service::MemoryService;
