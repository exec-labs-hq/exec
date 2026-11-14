use exec_agent_sources::adapters::adapter_for;
use exec_agent_sources::registry::*;

#[test]
fn test_exact_twelve_canonical_agents() {
    // Twelve agents with history adapters plus live-only Muse Code and OMP.
    assert_eq!(CANONICAL_HARNESS_IDS.len(), 14);
    assert_eq!(BUILTIN_AGENT_CATALOG.len(), 14);

    let expected = [
        "claude_code",
        "codex",
        "pi",
        "opencode",
        "antigravity",
        "copilot",
        "cursor",
        "grok_build",
        "hermes",
        "kimi_code",
        "prime_agent",
        "qwen_code",
    ];

    for id in expected {
        assert!(
            CANONICAL_HARNESS_IDS.contains(&id),
            "Missing canonical agent: {id}"
        );
        assert!(is_valid_harness(id));
        let adapter = adapter_for(id);
        assert!(adapter.is_some(), "Adapter missing for: {id}");
        assert_eq!(adapter.unwrap().harness_id(), id);
        let meta = get_agent_meta(id).expect("agent meta");
        let expected_category = if id == "prime_agent" {
            AgentCategory::Terminal
        } else {
            AgentCategory::Managed
        };
        assert_eq!(
            meta.category, expected_category,
            "Category mismatch for: {id}"
        );
    }
}

#[test]
fn test_antigravity_cli_compatibility_alias() {
    assert_eq!(normalize_harness_id("antigravity_cli"), Some("antigravity"));
    assert!(is_valid_harness("antigravity_cli"));
    let adapter = adapter_for("antigravity_cli");
    assert!(adapter.is_some());
    assert_eq!(adapter.unwrap().harness_id(), "antigravity");
}

#[test]
fn test_refuse_unknown_harness_ids() {
    assert_eq!(normalize_harness_id("unknown_bot"), None);
    assert_eq!(normalize_harness_id("custom_terminal"), None);
    assert_eq!(normalize_harness_id("bash"), None);
    // Droid was a built-in agent and was removed; its id must not come back through ingest.
    assert_eq!(normalize_harness_id("droid"), None);
    assert_eq!(normalize_harness_id("command_code"), None);
    assert!(!is_valid_harness("unknown_bot"));
    assert!(adapter_for("unknown_bot").is_none());
}

#[test]
fn live_only_managed_agents_are_accepted_for_ingest_without_a_history_adapter() {
    for id in ["muse_code", "omp"] {
        assert_eq!(normalize_harness_id(id), Some(id), "{id} must ingest");
        assert!(is_valid_harness(id));
        assert_eq!(get_agent_meta(id).unwrap().category, AgentCategory::Managed);
        assert!(adapter_for(id).is_none(), "{id} has no history adapter");
    }
    // Retired command_code stays unknown so it is quarantined, never replayed.
    assert_eq!(normalize_harness_id("command_code"), None);
}
