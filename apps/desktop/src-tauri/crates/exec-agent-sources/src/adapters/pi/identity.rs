//! Identity constants for Pi sessions.

pub const HARNESS_ID: &str = "pi";
pub const DISPLAY_NAME: &str = "Pi";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
