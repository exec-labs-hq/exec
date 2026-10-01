//! Identity helpers for Qwen Code.

pub const HARNESS_ID: &str = "qwen_code";
pub const DISPLAY_NAME: &str = "Qwen Code";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
