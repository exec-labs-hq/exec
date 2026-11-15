use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::ExecUiProvider;

fn call_check(arguments: serde_json::Value) -> Result<serde_json::Value, ErrorCode> {
    let provider = ExecUiProvider::new();
    provider
        .call(ToolCall {
            call_id: "c-1".into(),
            session: "s-1".into(),
            principal: Principal::LocalUser,
            tool: "lesson_check".into(),
            arguments,
            deadline: std::time::Instant::now() + std::time::Duration::from_secs(10),
        })
        .map(|output| output.value)
        .map_err(|error| error.code)
}

#[test]
fn lesson_check_descriptor_validates_as_read_only_unscoped_tool() {
    let catalog = ExecUiProvider::new().catalog();
    assert_eq!(catalog.len(), 1);
    let descriptor = &catalog[0];
    assert_eq!(descriptor.name, "lesson_check");
    assert!(descriptor.scope.is_none());
    descriptor.validate().expect("descriptor is valid");
}

#[test]
fn lesson_check_accepts_valid_lesson_and_reports_diagnostics_on_invalid_markup() {
    let ok = call_check(json!({
        "source": "{@state n = 2}\n<lesson title=\"Math\"><scene say=\"Two doubled is four.\"><stat label=\"Result\" value={n * 2}/></scene></lesson>"
    }))
    .expect("valid lesson succeeds");
    assert_eq!(ok["ok"], true);
    assert_eq!(ok["lessons"], 1);
    assert_eq!(ok["scenes"], 1);
    assert_eq!(ok["states"], json!(["n"]));
    assert_eq!(ok["diagnostics"], json!([]));

    let broken = call_check(json!({
        "source": "<lesson title=\"Broken\"><text>Stray</text><scene say=\"\"><graph nodes={[\"a\"]} edges={[[\"a\",\"missing\"]]}/>"
    }))
    .expect("broken lesson still returns structured diagnostics");
    assert_eq!(broken["ok"], false);
    let diagnostics = broken["diagnostics"]
        .as_array()
        .expect("diagnostics array")
        .iter()
        .filter_map(|item| item.as_str())
        .collect::<Vec<_>>();
    assert!(diagnostics
        .iter()
        .any(|d| d.contains("Unclosed <scene> element")));
    assert!(diagnostics
        .iter()
        .any(|d| d.contains("Unclosed <lesson> element")));
    assert!(diagnostics
        .iter()
        .any(|d| d.contains("lesson holds only scene elements")));
    assert!(diagnostics
        .iter()
        .any(|d| d.contains("scene say must not be empty")));
    assert!(diagnostics
        .iter()
        .any(|d| d.contains("graph edge references unknown node missing")));
}

#[test]
fn lesson_check_rejects_malformed_extra_or_oversized_arguments() {
    assert_eq!(
        call_check(json!("not-an-object")),
        Err(ErrorCode::InvalidArguments)
    );
    assert_eq!(call_check(json!({})), Err(ErrorCode::InvalidArguments));
    assert_eq!(
        call_check(json!({ "source": "<text>ok</text>", "extra": true })),
        Err(ErrorCode::InvalidArguments)
    );
    assert_eq!(
        call_check(json!({ "source": "x".repeat(140_000) })),
        Err(ErrorCode::InvalidArguments)
    );
}
