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

fn scan_if_present(path: &str, harness_id: &str) {
    let Ok(home) = std::env::var("HOME").map(PathBuf::from) else {
        return;
    };
    if !home.join(path).exists() {
        return;
    }
    let report = CodingHarnessUsageService::new().report(
        &home,
        "user-1",
        Vec::new(),
        enabled(harness_id),
        365,
        UsageProjectionScope::AllProjects,
    );
    assert_eq!(
        report
            .coverage
            .first()
            .expect("provider coverage")
            .integration_id,
        harness_id
    );
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn report_scans_real_antigravity_if_present() {
    scan_if_present(".gemini/antigravity-cli", "antigravity");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn report_scans_real_copilot_if_present() {
    scan_if_present(".copilot/session-store.db", "copilot");
}

#[test]
#[ignore = "requires real local home directory telemetry"]
fn report_scans_real_hermes_if_present() {
    scan_if_present(".hermes/state.db", "hermes");
}
