//! Identity helpers for Hermes.

pub const HARNESS_ID: &str = "hermes";
pub const DISPLAY_NAME: &str = "Hermes";

pub fn make_logical_key(session_id: &str, event_id: &str) -> String {
    format!("{session_id}:{event_id}")
}
