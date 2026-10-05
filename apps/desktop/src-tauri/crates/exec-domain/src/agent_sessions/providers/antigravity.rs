//! Guarded compatibility reader for Antigravity conversation summaries.

mod database;
mod sessions;
mod types;

pub use sessions::{list_sessions, parse_workspace_directory, session_directory};
pub use types::{
    db_path, transcript_path, validated_session_id, AntigravityRead, AntigravityReadError, AntigravitySessionFact,
    AntigravitySource, ANTIGRAVITY_PROVIDER_ID,
};

#[cfg(test)]
mod tests;
