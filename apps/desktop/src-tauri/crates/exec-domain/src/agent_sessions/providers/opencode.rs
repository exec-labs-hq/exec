//! Guarded compatibility reader for OpenCode session rows.

mod database;
mod sessions;
mod types;
mod transcript;

pub use sessions::{list_sessions, session_directory};
pub use transcript::export_transcript;
pub use types::{
    db_path, validated_session_id, OpenCodeRead, OpenCodeReadError, OpenCodeSessionFact,
    OpenCodeSource, OPENCODE_PROVIDER_ID,
};

#[cfg(test)]
mod tests;
