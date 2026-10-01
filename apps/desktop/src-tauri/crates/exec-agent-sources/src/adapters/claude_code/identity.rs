//! Identity constants for Claude Code sessions.

pub const HARNESS_ID: &str = "claude_code";
pub const DISPLAY_NAME: &str = "Claude Code";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
