use super::enabled::fallback_display_name;
use super::*;

#[test]
fn antigravity_legacy_id_normalizes_before_capability_lookup() {
    assert_eq!(canonical_id("antigravity_cli"), "antigravity");
    assert_eq!(
        capabilities("antigravity_cli").0,
        SessionSourceKind::AntigravitySummaryDatabase
    );
}

#[test]
fn persisted_harness_spellings_share_the_same_settings_id() {
    assert_eq!(
        integration_id_for_harness("terminal:curated:antigravity_cli"),
        "antigravity"
    );
    assert_eq!(integration_id_for_harness("chat:codex"), "codex");
    assert_eq!(
        integration_id_for_harness("terminal:custom:local_agent"),
        "terminal:custom:local_agent"
    );
}

#[test]
fn unreviewed_integration_has_visibility_without_a_parser() {
    assert_eq!(
        capabilities("future_agent"),
        (SessionSourceKind::Unsupported, UsageSourceKind::Unsupported)
    );
    assert_eq!(
        capabilities("copilot"),
        (
            SessionSourceKind::Unsupported,
            UsageSourceKind::CopilotDatabase
        )
    );
    assert_eq!(
        capabilities("hermes"),
        (
            SessionSourceKind::Unsupported,
            UsageSourceKind::HermesDatabase
        )
    );
    assert_eq!(
        capabilities("command_code"),
        (
            SessionSourceKind::Unsupported,
            UsageSourceKind::CommandCodeJsonl
        )
    );
}

#[test]
fn unknown_enabled_agent_gets_a_safe_readable_name() {
    assert_eq!(fallback_display_name("future_agent_2"), "Future Agent 2");
}
