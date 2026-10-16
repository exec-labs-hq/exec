//! Uniform byte budget for inspection results, including diagnostics and errors.
use serde_json::{json, Value};

pub(super) const MAX_RESULT_BYTES: usize = 16_000;
const PREVIEW_CHARS: usize = 1024;

/// Keep ordinary results intact; oversized results carry an explicit bounded JSON preview.
/// A character can need at most six bytes in JSON (control escape), so previews stay bounded.
pub(super) fn bounded(value: Value) -> Value {
    let serialized = serde_json::to_string(&value).unwrap_or_default();
    if serialized.len() <= MAX_RESULT_BYTES {
        return value;
    }
    let has_errors = value
        .get("errors")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    let errors = if has_errors {
        json!([{ "kind": "inspect", "message": "Page diagnostics were truncated.", "truncated": true }])
    } else {
        json!([])
    };
    json!({"truncated": true, "preview": serialized.chars().take(PREVIEW_CHARS).collect::<String>(), "errors": errors})
}

pub(super) fn error(message: &str) -> String {
    message.chars().take(PREVIEW_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_result_shapes_and_escaped_unicode_stay_inside_the_byte_budget() {
        for value in [
            json!({"errors": ["🦀".repeat(100000)]}),
            json!({"elements": [{"value": "\u{0000}".repeat(100000)}]}),
            json!({"value": "x".repeat(100000)}),
        ] {
            let result = bounded(value);
            assert_eq!(result["truncated"], true);
            assert!(serde_json::to_vec(&result).unwrap().len() <= MAX_RESULT_BYTES);
        }
        let small = json!({"ok": true, "text": "readable", "errors": []});
        assert_eq!(bounded(small.clone()), small);
    }
}
