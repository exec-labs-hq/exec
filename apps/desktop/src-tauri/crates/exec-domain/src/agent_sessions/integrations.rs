//! Canonical integration identity and Settings-derived observability scope.

mod enabled;
mod identity;
mod types;

pub use enabled::resolve_enabled;
pub use identity::{canonical_id, capabilities, integration_id_for_harness};
pub use types::{EnabledIntegration, SessionSourceKind, UsageSourceKind};

#[cfg(test)]
mod tests;
