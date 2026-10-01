//! Identity constants for Factory Droid sessions.

pub const HARNESS_ID: &str = "droid";
pub const DISPLAY_NAME: &str = "Droid";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
