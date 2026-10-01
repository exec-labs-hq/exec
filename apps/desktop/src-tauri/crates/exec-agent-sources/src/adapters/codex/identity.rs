//! Identity constants for Codex sessions.

pub const HARNESS_ID: &str = "codex";
pub const DISPLAY_NAME: &str = "Codex";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
