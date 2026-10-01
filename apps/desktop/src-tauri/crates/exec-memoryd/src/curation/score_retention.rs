//! Minimal audit scores that survive successful L5 candidate creation.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;
use serde_json::{Map, Value};

use super::checkpoint;

const SCORE_NAMES: [&str; 3] = ["reusable", "evidence", "sensitive"];

/// Returns only validated scalar L1 scores. Checkpoint prose, answers, and
/// story content must never cross this retention boundary.
pub(super) fn l1_scores(
    conn: &Connection,
    job_id: &str,
) -> Result<Option<String>, MemoryProtocolError> {
    let Some(checkpoint) = checkpoint::load(conn, job_id)? else {
        return Ok(None);
    };
    let mut scores = Map::new();
    for name in SCORE_NAMES {
        let Some(value) = checkpoint
            .data
            .pointer(&format!("/triage/{name}"))
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && (0.0..=1.0).contains(value))
        else {
            return Ok(None);
        };
        scores.insert(name.into(), Value::from(value));
    }
    serde_json::to_string(&Value::Object(scores))
        .map(Some)
        .map_err(internal)
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
