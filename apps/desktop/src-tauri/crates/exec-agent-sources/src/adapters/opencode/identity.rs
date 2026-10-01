//! Identity constants for OpenCode sessions.

pub const HARNESS_ID: &str = "opencode";
pub const DISPLAY_NAME: &str = "OpenCode";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
