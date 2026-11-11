//! Keep a function answer intact as JSON before the voice host receives it.

pub(super) fn bounded(output: String) -> String {
    const MAX_BYTES: usize = 16_384;
    let parsed = match serde_json::from_str::<serde_json::Value>(&output) {
        Ok(value) => value,
        Err(_) => return serde_json::json!({ "ok": false, "error": "The function returned an invalid answer." }).to_string(),
    };
    if output.len() <= MAX_BYTES {
        return output;
    }
    let ok = parsed
        .get("ok")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let envelope = |end| {
        serde_json::json!({ "ok": ok, "truncated": true, "preview": &output[..end] }).to_string()
    };
    let mut low = 0;
    let mut high = output.len().min(MAX_BYTES);
    while !output.is_char_boundary(high) {
        high -= 1;
    }
    let mut best = envelope(0);
    while low <= high {
        let mut end = low + (high - low) / 2;
        while !output.is_char_boundary(end) {
            end -= 1;
        }
        let candidate = envelope(end);
        if candidate.len() <= MAX_BYTES {
            best = candidate;
            low = end + output[end..].chars().next().map_or(1, char::len_utf8);
        } else {
            if end == 0 {
                break;
            }
            high = end - 1;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::bounded;

    #[test]
    fn large_answers_are_valid_json_even_with_multibyte_and_control_characters() {
        for unit in ["日", "😀", "\n", "\"", "\u{1}"] {
            let input = serde_json::json!({ "ok": true, "text": unit.repeat(30_000) }).to_string();
            let output = bounded(input);
            assert!(serde_json::from_str::<serde_json::Value>(&output).is_ok());
            assert!(output.len() <= 16_384);
        }
    }

    #[test]
    fn short_valid_answers_are_unchanged() {
        let input = "{\"ok\":true,\"text\":\"日\"}".to_owned();
        assert_eq!(bounded(input.clone()), input);
    }

    #[test]
    fn malformed_answers_are_reported_as_valid_failed_json() {
        let parsed: serde_json::Value = serde_json::from_str(&bounded("{".into())).unwrap();
        assert_eq!(parsed["ok"], false);
    }
}
