//! Self-hosted provider failures published over MCP.
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::tool;

#[test]
fn unconfigured_generation_is_never_retryable_and_keeps_per_kind_copy() {
    for (kind, word) in [
        ("image", "Image"),
        ("voice", "Voice"),
        ("music", "Music"),
        ("sfx", "Sound effects"),
        ("transcribe", "Caption"),
        ("", "Media"),
    ] {
        let error = crate::oss::generation_not_configured_for_kind(kind);
        let published = tool(&error);
        assert_eq!(published.code, ErrorCode::NotAllowed, "{kind}");
        assert!(
            !published.code.retryable(),
            "an agent must not loop on a missing key ({kind})"
        );
        assert!(
            published.message.starts_with(word),
            "{kind}: {}",
            published.message
        );
        assert!(published.message.contains("OPENROUTER_API_KEY"), "{kind}");
        assert_eq!(
            published.details,
            Some(json!({"reason": "generation_not_configured"})),
            "{kind}"
        );
    }
}

#[test]
fn a_genuinely_unavailable_provider_stays_retryable() {
    assert!(ErrorCode::ProviderUnavailable.retryable());
    assert!(!ErrorCode::NotAllowed.retryable());
}
