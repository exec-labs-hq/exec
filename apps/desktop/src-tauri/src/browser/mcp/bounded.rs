//! Bound page results before WebKit serializes them across the native boundary.

use serde_json::Value;

pub(super) const MAX_PAGE_RESULT_BYTES: usize = 64 * 1024;

pub(super) fn parse_result(serialized: &str, id: &str) -> Result<Value, String> {
    if serialized.len() > MAX_PAGE_RESULT_BYTES {
        return Err("The page result is too large. Read a smaller part of the page.".to_owned());
    }
    let result = serde_json::from_str::<Value>(serialized)
        .map_err(|_| "The browser returned an unreadable page result.".to_owned())?;
    if result.get("id").and_then(Value::as_str) != Some(id) {
        return Err("The browser returned a mismatched page result.".to_owned());
    }
    if let Some(err) = result.get("error").and_then(Value::as_str) {
        return Err(err.to_owned());
    }
    Ok(result)
}

/// `id` is the caller's trusted request ID; a page cannot enlarge the fallback envelope.
pub(crate) fn expression(script: &str, id: &str, max_bytes: usize) -> String {
    let body = include_str!("bounded-result.js").replace("/* PAGE_EXPRESSION */", script);
    let id = serde_json::to_string(id).expect("a string is valid JSON");
    format!("(function(id, limit){{{body}}})({id},{max_bytes})")
}

#[cfg(test)]
mod tests {
    use super::{expression, parse_result, MAX_PAGE_RESULT_BYTES};
    use crate::browser::mcp::script_tests::run_node;

    #[test]
    fn bounded_results_preserve_small_answers() {
        run_node(
            "",
            &expression("({id:'request', ok:true, count:2})", "request", 16_000),
            "assert.deepEqual(result, {id:'request', ok:true, count:2});",
        );
    }

    #[test]
    fn aggregate_results_and_errors_fit_the_serialized_utf8_budget() {
        for script in [
            "({ok:true, elements:Array.from({length:100}, () => ({value:'🙂'.repeat(1000)}))})",
            "({error:'\\\"\\\\\\n🙂'.repeat(1000000)})",
        ] {
            run_node(
                "",
                &expression(script, "request", 16_000),
                "assert.equal(result.id,'request'); assert.equal(result.truncated,true); assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16000);",
            );
        }
    }

    #[test]
    fn host_refuses_oversized_results_even_if_page_builtins_are_tampered_with() {
        let result = serde_json::json!({"id":"request", "value":"x".repeat(MAX_PAGE_RESULT_BYTES)});
        assert!(parse_result(&result.to_string(), "request").is_err());
    }

    #[test]
    fn truncated_unicode_remains_valid_for_the_native_json_decoder() {
        for script in [
            "({error:'🦀'.repeat(1000000)})",
            "({value:'🦀'.repeat(1000000)})",
        ] {
            let script = expression(script, "request", 16_000);
            let output = std::process::Command::new("node")
                .args([
                    "-e",
                    &format!("process.stdout.write(JSON.stringify({script}))"),
                ])
                .output()
                .unwrap();
            assert!(output.status.success());
            let value: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(value["truncated"], true);
        }
    }
}
