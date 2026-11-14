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
        capabilities("hermes"),
        (
            SessionSourceKind::Unsupported,
            UsageSourceKind::HermesDatabase
        )
    );
}

/// Reading an agent's sessions is separate from reading its usage: adding the first must not
/// change the second.
#[test]
fn a_reviewed_session_source_leaves_the_usage_source_alone() {
    for (id, usage) in [
        ("copilot", UsageSourceKind::CopilotDatabase),
        ("prime_agent", UsageSourceKind::Unsupported),
        ("muse_code", UsageSourceKind::Unsupported),
        ("grok_build", UsageSourceKind::Unsupported),
        ("cursor", UsageSourceKind::Unsupported),
    ] {
        assert_eq!(capabilities(id), (SessionSourceKind::Transcript(id), usage));
    }
}

#[test]
fn unknown_enabled_agent_gets_a_safe_readable_name() {
    assert_eq!(fallback_display_name("future_agent_2"), "Future Agent 2");
}

#[test]
fn known_display_names_cover_managed_and_curated_terminal_agents() {
    for (id, expected) in [
        ("antigravity_cli", "Antigravity"),
        ("omp", "OMP"),
        ("prime_agent", "Prime Agent"),
        ("droid", "Droid"),
        ("mistral_vibe", "Mistral Vibe"),
    ] {
        assert_eq!(identity::known_display_name(id), Some(expected), "{id}");
    }
}
