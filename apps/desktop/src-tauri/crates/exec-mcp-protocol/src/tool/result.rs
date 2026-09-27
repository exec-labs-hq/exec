use serde_json::{json, Value};

use crate::limits::{MAX_IMAGE_BYTES, MAX_RESULT_BYTES};

use super::{ErrorCode, ToolError, ToolOutcome};

/// The MCP `tools/call` result for an outcome.
///
/// A failure is a result with `isError`, never a JSON-RPC error, so the model
/// sees it and can react. A value or image too large to return, or an image an
/// agent could not display, becomes a failure.
pub fn call_result(outcome: &ToolOutcome) -> Value {
    let output = match outcome {
        Ok(output) => output,
        Err(error) => return error_result(error),
    };
    let text = output.value.to_string();
    if text.len() > MAX_RESULT_BYTES {
        return failure("The result was too large to return. Ask for less at a time.");
    }
    let mut content = vec![json!({ "type": "text", "text": text })];
    if let Some(image) = &output.image {
        if image.data.len() > MAX_IMAGE_BYTES {
            return failure("The image was too large to return.");
        }
        if !image.is_well_formed() {
            return failure("The image could not be returned.");
        }
        content.push(json!({ "type": "image", "data": image.data, "mimeType": image.mime_type }));
    }
    let mut result = json!({ "content": content, "isError": false });
    if output.value.is_object() {
        result["structuredContent"] = output.value.clone();
    }
    result
}

fn failure(message: &str) -> Value {
    error_result(&ToolError::new(ErrorCode::ToolFailed, message))
}

fn error_result(error: &ToolError) -> Value {
    let mut structured_content = json!({
        "code": error.code,
        "retryable": error.code.retryable(),
        "message": error.message,
    });
    if let Some(details) = &error.details {
        structured_content["details"] = details.clone();
    }
    json!({
        "content": [{ "type": "text", "text": error.message }],
        "structuredContent": structured_content,
        "isError": true,
    })
}
