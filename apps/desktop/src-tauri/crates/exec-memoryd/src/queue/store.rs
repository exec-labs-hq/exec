//! Durable SQLite persistence for the synchronization work queue.
//!
//! Decomposed into modular units adhering to the under-300-lines contract:
//! - `job`: Record types, enqueue, and coalescing
//! - `lease`: Leasing, renewal, and expired lease reclamation
//! - `lifecycle`: Mark running, progress, conditional completion, retry backoff, cancellation, pruning
//! - `status`: Aggregate sync status projection

pub use super::job::*;
pub use super::lease::*;
pub use super::lifecycle::*;
pub use super::status::*;
