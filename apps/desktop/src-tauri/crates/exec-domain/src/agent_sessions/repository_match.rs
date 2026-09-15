//! Canonical repository identity resolved from bounded filesystem reads.

mod cache;
mod fingerprint;
mod resolver;

pub use cache::IdentityCache;
pub use fingerprint::{fingerprint, fingerprint_of};
pub use resolver::common_dir_of;
pub use resolver::resolve_identity;

#[cfg(test)]
mod tests;
