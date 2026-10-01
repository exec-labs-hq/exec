//! Identity helpers for Cursor agent.

pub const HARNESS_ID: &str = "cursor";
pub const DISPLAY_NAME: &str = "Cursor";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
