//! Durable coalescing work queue for background ingestion and historical synchronization.

pub mod cancellation;
pub mod idle;
pub mod job;
pub mod lease;
pub mod lifecycle;
pub mod reconcile;
pub mod status;
pub mod store;
pub mod worker;

pub use cancellation::CancellationRegistry;
pub use reconcile::run_reconcile_source;
pub use store::*;
pub use worker::run_queue_worker;
