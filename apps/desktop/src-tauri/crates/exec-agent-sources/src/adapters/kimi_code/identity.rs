//! Identity helpers for Kimi Code.

pub const HARNESS_ID: &str = "kimi_code";
pub const DISPLAY_NAME: &str = "Kimi Code";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
