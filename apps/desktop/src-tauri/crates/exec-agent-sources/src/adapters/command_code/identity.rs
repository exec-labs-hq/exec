//! Identity helpers for Command Code.

pub const HARNESS_ID: &str = "command_code";
pub const DISPLAY_NAME: &str = "Command Code";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
