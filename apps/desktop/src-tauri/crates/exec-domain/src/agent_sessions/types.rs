//! Shared types, bounds, and renderer-safe projections for Agent sessions.
//!
//! Everything here is either an internal fact this process owns or a
//! deliberately narrow projection of one. The two must not be merged: private
//! types carry paths and native identities, and none of them implement
//! `Serialize`.

mod bounds;
mod domain;
mod projection;
mod reasons;
mod text;

pub use bounds::*;
pub use domain::*;
pub use projection::*;
pub use reasons::{session_error, AgentSessionReason, AGENT_SESSION_ERROR_PREFIX};
pub use text::{fallback_title, sanitize_display_text};

#[cfg(test)]
mod tests;
