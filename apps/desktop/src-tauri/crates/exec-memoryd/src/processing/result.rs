//! Reads what a finished run found out of its stored judgement.
use exec_memory_protocol::ChatProcessingResult;
use serde_json::Value;

/// Older runs stored a bare outcome and newer ones a writer result, so both
/// shapes are understood here and nowhere else.
pub fn summarize(judgement: &Value, finished_at: i64) -> ChatProcessingResult {
    let has_candidate = judgement
        .get("candidate_id")
        .and_then(Value::as_str)
        .is_some();
    let outcome = judgement
        .pointer("/outcome/outcome")
        .and_then(Value::as_str);
    let flag = |key: &str| judgement.get(key).and_then(Value::as_bool).unwrap_or(false);
    ChatProcessingResult {
        finished_at,
        suggested: judgement
            .get("suggested")
            .and_then(Value::as_u64)
            .unwrap_or(u64::from(has_candidate)) as usize,
        already_known: flag("already_known") || outcome == Some("confirmed"),
        blocked_by_archive: flag("blocked_by_archive") || outcome == Some("blocked_archived"),
    }
}
