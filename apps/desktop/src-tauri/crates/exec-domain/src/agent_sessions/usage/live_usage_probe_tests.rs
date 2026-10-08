#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::PathBuf;

use super::*;

fn enabled(id: &str) -> Vec<EnabledIntegration> {
    let (session_source, usage_source) = super::super::integrations::capabilities(id);
    vec![EnabledIntegration {
        id: id.to_string(),
        display_name: id.to_string(),
        session_source,
        usage_source,
    }]
}

/// Reads this machine's real history for one harness and prints what it found.
/// Run with `cargo test -p exec-domain live_usage -- --ignored --nocapture`.
fn probe(harness_id: &str) {
    let Ok(home) = std::env::var("HOME").map(PathBuf::from) else {
        return;
    };
    let report = CodingHarnessUsageService::new().report(&home, enabled(harness_id), 30);
    let processed: u64 = report
        .buckets
        .iter()
        .map(|bucket| {
            bucket.tokens.uncached_input_tokens
                + bucket.tokens.cache_read_tokens
                + bucket.tokens.cache_write_tokens
                + bucket.tokens.output_tokens
        })
        .sum();
    let cost: f64 = report.buckets.iter().map(|bucket| bucket.cost_usd).sum();
    let unpriced: u64 = report
        .buckets
        .iter()
        .map(|bucket| bucket.unpriced_tokens)
        .sum();
    println!(
        "{harness_id}: {:?}, {} buckets, {processed} tokens, ${cost:.2}, {unpriced} unpriced",
        report.harnesses[0].status,
        report.buckets.len()
    );
    assert_eq!(report.harnesses[0].harness_id, harness_id);
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_codex() {
    probe("codex");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_claude_code() {
    probe("claude_code");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_pi() {
    probe("pi");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_opencode() {
    probe("opencode");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_copilot() {
    probe("copilot");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_hermes() {
    probe("hermes");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn live_usage_antigravity() {
    probe("antigravity");
}
