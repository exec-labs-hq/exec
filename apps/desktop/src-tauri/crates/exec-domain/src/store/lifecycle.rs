//! Local SQLite lifecycle operations.
//!
//! These operations are intentionally explicit.  Normal application activity
//! never deletes history or rewrites the search index.  A caller must choose a
//! retention cutoff or request a repair, which keeps the local ledger
//! recoverable and makes maintenance behavior easy to audit.

// L5 deliberately exposes no maintenance UI.  The upcoming settings and
// recovery flows call these tested local-only primitives, so retain them even
// before that user-facing wiring lands.
#![allow(dead_code)]

mod health;
mod retention;
mod types;

pub use retention::run_retention;
pub(crate) use types::{RetentionResult, StoreHealth};

#[cfg(test)]
mod tests;
