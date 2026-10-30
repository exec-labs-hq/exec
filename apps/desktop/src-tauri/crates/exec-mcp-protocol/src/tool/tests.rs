use serde_json::{json, Value};

use crate::limits::{DEFAULT_TIMEOUT, MAX_IMAGE_BYTES, MAX_RESULT_BYTES, MAX_TIMEOUT};

use super::*;

fn descriptor(name: &str) -> ToolDescriptor {
    ToolDescriptor {
        name: name.into(),
        title: None,
        description: "Reads a page.".into(),
        input_schema: json!({ "type": "object", "properties": {} }),
        effect: Effect::Read,
        scope: None,
        timeout_ms: None,
        max_in_flight: None,
        class: ToolClass::Call,
    }
}

#[test]
fn only_well_formed_declarations_validate() {
    assert!(descriptor("browser_read").validate().is_ok());
    assert!(descriptor("Browser-Read").validate().is_err());
    assert!(descriptor("").validate().is_err());
    let mut no_schema = descriptor("browser_read");
    no_schema.input_schema = json!({ "type": "string" });
    assert!(no_schema.validate().is_err());
}

#[test]
fn timeouts_default_and_are_capped() {
    let mut tool = descriptor("browser_read");
    assert_eq!(tool.timeout(), DEFAULT_TIMEOUT);
    tool.timeout_ms = Some(u64::MAX);
    assert_eq!(tool.timeout(), MAX_TIMEOUT);
}

#[test]
fn listings_carry_annotations() {
    let listing = descriptor("browser_read").to_listing();
    assert_eq!(listing["annotations"]["readOnlyHint"], true);
    assert_eq!(listing["annotations"]["openWorldHint"], false);
    assert_eq!(listing["inputSchema"]["type"], "object");
}

#[test]
fn failures_are_results_the_model_can_see() {
    let result = call_result(&Err(ToolError::new(ErrorCode::Busy, "Try again.")));
    assert_eq!(result["isError"], true);
    assert_eq!(result["structuredContent"]["code"], "busy");
    assert_eq!(result["structuredContent"]["retryable"], true);
    assert_eq!(result["content"][0]["text"], "Try again.");
}

#[test]
fn failures_include_bounded_recovery_details() {
    let result = call_result(&Err(ToolError::new(
        ErrorCode::Busy,
        "Browser tab limit reached.",
    )
    .with_details(json!({ "active": 8, "limit": 8, "resource": "browser_tab" }))));
    assert_eq!(result["structuredContent"]["details"]["active"], 8);

    let oversized = ToolError::new(ErrorCode::Busy, "Browser tab limit reached.")
        .with_details(json!({ "tabs": "x".repeat(8 * 1024) }));
    assert!(oversized.details.is_none());
}

fn ok(value: Value) -> ToolOutcome {
    Ok(value.into())
}

fn with_image(mime_type: &str, data: String) -> ToolOutcome {
    Ok(ToolOutput {
        value: json!({ "width": 2 }),
        image: Some(ToolImage {
            mime_type: mime_type.into(),
            data,
        }),
    })
}

#[test]
fn successes_carry_structured_content_only_for_objects() {
    assert_eq!(
        call_result(&ok(json!({"url": "x"})))["structuredContent"]["url"],
        "x"
    );
    assert!(call_result(&ok(json!("text")))
        .get("structuredContent")
        .is_none());
}

#[test]
fn oversized_results_become_failures() {
    let huge = json!({ "text": "x".repeat(MAX_RESULT_BYTES) });
    assert_eq!(call_result(&ok(huge))["isError"], true);
}

#[test]
fn images_follow_the_text_as_image_content() {
    let result = call_result(&with_image("image/jpeg", "/9j/4AAQ".into()));
    assert_eq!(result["isError"], false);
    assert_eq!(result["content"][0]["type"], "text");
    assert_eq!(result["content"][1]["type"], "image");
    assert_eq!(result["content"][1]["mimeType"], "image/jpeg");
    assert_eq!(result["content"][1]["data"], "/9j/4AAQ");
    assert_eq!(result["structuredContent"]["width"], 2);
}

#[test]
fn images_an_agent_cannot_display_become_failures() {
    for (mime_type, data) in [
        ("image/gif", "R0lGODlh".to_owned()),
        ("image/jpeg", String::new()),
        ("image/jpeg", "not base64!".to_owned()),
        ("image/jpeg", "abc".to_owned()),
        ("image/jpeg", "A".repeat(MAX_IMAGE_BYTES + 4)),
    ] {
        let result = call_result(&with_image(mime_type, data));
        assert_eq!(result["isError"], true, "{mime_type}");
        assert_eq!(result["structuredContent"]["code"], "tool_failed");
    }
}

#[test]
fn unknown_error_codes_read_as_internal() {
    let code: ErrorCode = serde_json::from_value(json!("from_the_future")).unwrap();
    assert_eq!(code, ErrorCode::Internal);
}

#[test]
fn outcomes_survive_the_wire() {
    for outcome in [
        Err(ToolError::new(ErrorCode::Timeout, "Too slow.")),
        ok(json!({ "url": "x" })),
        with_image("image/png", "iVBORw0K".into()),
    ] {
        let wire = serde_json::to_value(WireOutcome::from(outcome.clone())).unwrap();
        let back: WireOutcome = serde_json::from_value(wire).unwrap();
        assert_eq!(ToolOutcome::from(back), outcome);
    }
}

#[test]
fn a_result_without_an_image_keeps_its_wire_shape() {
    let wire = serde_json::to_value(WireOutcome::from(ok(json!(1)))).unwrap();
    assert_eq!(wire, json!({ "status": "ok", "value": 1 }));
}

#[test]
fn a_tool_class_defaults_to_call_and_is_written_only_when_parked() {
    let mut tool = descriptor("orchestration_wait");
    let call = serde_json::to_value(&tool).unwrap();
    assert!(
        call.get("class").is_none(),
        "an ordinary tool's wire form is unchanged"
    );
    let read: ToolDescriptor = serde_json::from_value(call).unwrap();
    assert_eq!(read.class, ToolClass::Call);

    tool.class = ToolClass::Parked;
    let parked = serde_json::to_value(&tool).unwrap();
    assert_eq!(parked["class"], "parked");
    let read: ToolDescriptor = serde_json::from_value(parked).unwrap();
    assert_eq!(read.class, ToolClass::Parked);
}

#[test]
fn an_agent_listing_never_reveals_class_or_scope() {
    let mut tool = descriptor("orchestration_wait");
    tool.class = ToolClass::Parked;
    tool.scope = Some(Scope::OrchestrationMember);
    let listing = tool.to_listing().to_string();
    assert!(!listing.contains("parked") && !listing.contains("Orchestration"));
}
