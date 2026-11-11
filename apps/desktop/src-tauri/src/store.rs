//! Desktop-facing re-export of the portable workspace store.
//!
//! SQLite state and every query live in `exec-domain` and are owned at runtime
//! by `execd`. This module only re-exports the domain store types that the
//! desktop shell still names directly (storage-upgrade preflight types and the
//! test fixture surface). Only the integration tests still name these, so the module is test-only.

pub use exec_domain::store::*;

/// Compatibility fixture surface for desktop integration tests.
///
/// The production facade deliberately does not enable the domain's in-memory
/// store constructor; Cargo enables it only for this package's test target.
#[cfg(test)]
pub(crate) mod tests {
    pub(crate) use exec_domain::store::test_support::store_with_conversation;
}
