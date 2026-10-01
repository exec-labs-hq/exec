//! Identity helpers for Grok Build.

pub const HARNESS_ID: &str = "grok_build";
pub const DISPLAY_NAME: &str = "Grok Build";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
