//! Typed organization calls and the finite Tauri commands that expose them.
//!
//! The Go API remains the only authorization boundary. These adapters validate
//! bounded path input, make one bounded request, and persist no organization
//! state locally.

mod models;
pub mod validation;

pub use models::{BootstrapView, OrganizationView};

#[cfg(test)]
mod tests;
