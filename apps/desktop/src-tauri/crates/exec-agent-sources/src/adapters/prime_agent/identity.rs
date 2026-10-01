//! Identity helpers for Prime Agent.

pub const HARNESS_ID: &str = "prime_agent";
pub const DISPLAY_NAME: &str = "Prime Agent";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
