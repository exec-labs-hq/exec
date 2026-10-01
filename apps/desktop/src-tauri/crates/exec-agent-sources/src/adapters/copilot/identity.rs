//! Identity helpers for GitHub Copilot CLI.

pub const HARNESS_ID: &str = "copilot";
pub const DISPLAY_NAME: &str = "Copilot";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
