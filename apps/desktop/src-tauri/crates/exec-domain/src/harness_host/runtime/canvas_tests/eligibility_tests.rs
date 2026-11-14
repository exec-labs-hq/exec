//! The Canvas eligibility table is data: exactly the verified agents are offered (contracts 12.5).
use super::super::canvas_types::{canvas_harness_verified, require_canvas_eligible};
use super::super::*;

const VERIFIED: [&str; 12] = [
    "codex",
    "claude_code",
    "copilot",
    "kimi_code",
    "grok_build",
    "opencode",
    "antigravity_cli",
    "cursor",
    "muse_code",
    "hermes",
    "omp",
    "pi",
];

#[test]
fn only_the_core_verified_agents_are_eligible() {
    for id in VERIFIED {
        assert!(require_canvas_eligible(id).is_ok(), "{id}");
    }
    for id in ["unknown", ""] {
        let error = require_canvas_eligible(id).unwrap_err();
        assert_eq!(error.code, "unsupported_capability", "{id}");
        assert_eq!(
            error.message,
            "Canvas is not available for this agent yet. Choose another agent."
        );
        assert!(!error.retryable);
    }
}

#[test]
fn the_table_names_each_candidate_once_and_derives_eligibility_from_its_flag() {
    let mut ids: Vec<&str> = CANVAS_HARNESS_SUPPORT.iter().map(|row| row.id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 12);
    for row in CANVAS_HARNESS_SUPPORT {
        assert_eq!(canvas_harness_verified(row.id), row.verified);
        assert_eq!(VERIFIED.contains(&row.id), row.verified, "{}", row.id);
    }
}
