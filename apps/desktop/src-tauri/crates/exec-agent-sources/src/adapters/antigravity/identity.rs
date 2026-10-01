//! Identity constants and keys for Antigravity sessions.

use sha2::{Digest, Sha256};

pub const HARNESS_ID: &str = "antigravity";
pub const DISPLAY_NAME: &str = "Antigravity";

/// Creates the deterministic logical key for an Antigravity transcript event:
/// `conversationId + step_index + source + type`
pub fn make_logical_key(
    conversation_id: &str,
    step_index: u64,
    source: &str,
    event_type: &str,
) -> String {
    format!("{conversation_id}:{step_index}:{source}:{event_type}")
}

/// Generates a SHA-256 revision hash for a normalized event payload.
pub fn make_revision_hash(payload_bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(payload_bytes);
    format!("{:x}", hasher.finalize())
}
