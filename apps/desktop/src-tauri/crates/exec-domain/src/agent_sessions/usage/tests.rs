#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use std::fs;

fn record(source: &str) -> JsonlRecordProjection {
    serde_json::from_str(source).expect("fixture parses")
}

fn text(value: &str) -> ProjectedText {
    ProjectedText {
        value: Some(value.to_string()),
        invalid: false,
    }
}

fn temporary_directory(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("exec-usage-{label}-{}", uuid::Uuid::new_v4()))
}

fn repository(path: &Path) -> Repository {
    Repository {
        id: "repository-1".into(),
        name: "Project".into(),
        path: path.to_string_lossy().into_owned(),
        base_branch: "main".into(),
        origin: "local".into(),
        remote_url: None,
        color: None,
        avatar_url: None,
        created_at: 0,
        updated_at: 0,
    }
}

fn enabled(ids: &[&str]) -> Vec<EnabledIntegration> {
    ids.iter()
        .map(|id| {
            let (session_source, usage_source) = super::super::integrations::capabilities(id);
            EnabledIntegration {
                id: (*id).to_string(),
                display_name: (*id).to_string(),
                session_source,
                usage_source,
            }
        })
        .collect()
}

#[test]
fn codex_uses_incremental_usage_not_cumulative_snapshots() {
    let mut file = FileUsage {
        recorded_cwd: Some(PathBuf::from("/tmp/project")),
        ..FileUsage::default()
    };
    parse_codex_record(
        &record(
            r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:10:00Z","payload":{"usage":{"input_tokens":10,"cached_input_tokens":2,"cache_write_input_tokens":3,"output_tokens":4,"reasoning_output_tokens":1,"total_tokens":14},"thread_token_usage":{"input_tokens":10,"output_tokens":4,"total_tokens":14}}}"#,
        ),
        &mut file,
        0,
    );
    parse_codex_record(
        &record(
            r#"{"type":"token_usage_record","timestamp":"2026-09-08T12:11:00Z","payload":{"usage":{"input_tokens":5,"cached_input_tokens":4,"cache_write_input_tokens":1,"output_tokens":2,"reasoning_output_tokens":0,"total_tokens":7},"thread_token_usage":{"input_tokens":15,"output_tokens":6,"total_tokens":21}}}"#,
        ),
        &mut file,
        0,
    );
    assert_eq!(file.total.input_tokens, 15);
    assert_eq!(file.total.output_tokens, 6);
    assert_eq!(file.total.total_tokens, 21);
    assert_eq!(file.total.cached_read_tokens, 6);
}

#[test]
fn usage_before_workspace_evidence_is_not_retroactively_attributed() {
    let mut file = FileUsage::default();
    file.record(
        Utc::now().timestamp(),
        0,
        ParsedUsage::from_fields(10, 5, 0, 0, 0, Some(15), None),
    );
    record_working_directory(&mut file, &text("/tmp/project"));

    assert_eq!(file.total.total_tokens, 0);
    assert!(!has_usable_usage_timestamp(
        Utc::now().timestamp().saturating_add(1)
    ));
}

#[test]
fn conflicting_workspace_evidence_drops_the_entire_usage_session() {
    let timestamp = Utc::now().timestamp();
    let mut file = FileUsage::default();
    record_working_directory(&mut file, &text("/tmp/first"));
    file.record(
        timestamp,
        0,
        ParsedUsage::from_fields(10, 5, 0, 0, 0, Some(15), None),
    );
    record_working_directory(&mut file, &text("/tmp/second"));

    let mut accumulator = ReportAccumulator::new(Vec::new(), 7, timestamp, false);
    let acceptance = accumulator.add_scan(
        HarnessSpec {
            id: "codex".to_string(),
            display_name: "Codex".to_string(),
        },
        ProviderScan {
            status: UsageSourceStatus::Available,
            records_read: file.observed_events(),
            files: vec![file],
        },
        "user-1",
    );
    let coverage = coverage_from_scan(&enabled(&["codex"]).remove(0), acceptance);

    assert_eq!(coverage.state, CoverageState::Partial);
    assert_eq!(coverage.records_admitted, 0);
    assert_eq!(accumulator.finish().summary.total_tokens, 0);
}

#[test]
fn pi_preserves_reported_cost_and_cache_fields() {
    let mut file = FileUsage::default();
    parse_pi_record(
        &record(r#"{"type":"session","version":3,"cwd":"/tmp/project"}"#),
        &mut file,
        0,
    );
    parse_pi_record(
        &record(
            r#"{"type":"message","timestamp":"2026-09-08T12:10:00Z","message":{"role":"assistant","model":"pi-model"},"usage":{"input":10,"output":4,"cacheRead":2,"cacheWrite":3,"reasoning":1,"totalTokens":17,"cost":{"total":0.0123456}}}"#,
        ),
        &mut file,
        0,
    );
    assert_eq!(file.total.total_tokens, 17);
    assert_eq!(file.total.cached_write_tokens, 3);
    assert_eq!(file.total.cost_microusd, 12_346);
    assert_eq!(file.current_model.as_deref(), Some("pi-model"));
    assert_eq!(
        file.total.summary().cost.accuracy,
        UsageCostAccuracy::HarnessReported
    );
}

#[test]
fn claude_records_tokens_without_inferred_cost() {
    let mut file = FileUsage::default();
    parse_claude_record(
        &record(
            r#"{"type":"assistant","cwd":"/tmp/project","timestamp":"2026-09-08T12:10:00Z","message":{"model":"claude-3-5-sonnet","usage":{"input_tokens":100000,"output_tokens":20000,"cache_read_input_tokens":50000,"cache_creation_input_tokens":10000}}}"#,
        ),
        &mut file,
        0,
    );
    assert_eq!(file.total.total_tokens, 180_000);
    assert_eq!(file.current_model.as_deref(), Some("claude-3-5-sonnet"));
    assert_eq!(
        file.total.summary().cost.accuracy,
        UsageCostAccuracy::Unavailable
    );
    assert_eq!(file.total.summary().cost.cost_usd, None);
}

#[test]
fn partial_cost_is_never_mislabeled_as_complete() {
    let mut aggregate = UsageAccumulator::default();
    aggregate.add(ParsedUsage::from_fields(
        1,
        1,
        0,
        0,
        0,
        Some(2),
        Some(1_000),
    ));
    aggregate.add(ParsedUsage::from_fields(1, 1, 0, 0, 0, Some(2), None));
    let cost = aggregate.summary().cost;
    assert_eq!(cost.cost_usd, Some(0.001));
    assert_eq!(cost.accuracy, UsageCostAccuracy::Partial);
}

#[test]
fn capped_scan_cost_is_never_mislabeled_as_complete() {
    let mut aggregate = UsageAccumulator::default();
    aggregate.add(ParsedUsage::from_fields(
        1,
        1,
        0,
        0,
        0,
        Some(2),
        Some(1_000),
    ));
    aggregate.mark_cost_incomplete();
    let cost = aggregate.summary().cost;
    assert_eq!(cost.cost_usd, Some(0.001));
    assert_eq!(cost.accuracy, UsageCostAccuracy::Partial);
}

#[test]
fn lookback_is_finite() {
    assert!(valid_lookback_days(7));
    assert!(valid_lookback_days(365));
    assert!(!valid_lookback_days(0));
}

#[test]
fn report_matches_a_codex_session_to_its_repository_without_returning_a_path() {
    let root = temporary_directory("codex-report");
    let project = root.join("project");
    let home = root.join("home");
    fs::create_dir_all(project.join(".git")).expect("git directory");
    let sessions = home.join(".codex/sessions/2026/09/09");
    fs::create_dir_all(&sessions).expect("session directory");
    let timestamp = Utc::now().to_rfc3339();
    fs::write(
            sessions.join("rollout.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":10,\"cached_input_tokens\":2,\"cache_write_input_tokens\":3,\"output_tokens\":4,\"reasoning_output_tokens\":1,\"total_tokens\":14}}}}}}\n",
                project.display()
            ),
        )
        .expect("session file");

    let report = CodingHarnessUsageService::new().report(
        &home,
        "user-1",
        vec![repository(&project)],
        enabled(&["codex"]),
        7,
        UsageProjectionScope::CurrentProject,
    );
    let project_report = report.repositories.first().expect("repository report");
    assert_eq!(project_report.summary.input_tokens, 10);
    assert_eq!(project_report.summary.cached_read_tokens, 2);
    assert_eq!(project_report.summary.cost.cost_usd, None);
    assert_eq!(project_report.by_harness[0].harness_id, "codex");
    let serialized = serde_json::to_string(&report).expect("serialized report");
    assert!(!serialized.contains(&project.to_string_lossy().to_string()));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn oversized_jsonl_file_does_not_hide_later_valid_usage() {
    let root = temporary_directory("oversized-jsonl");
    let project = root.join("project");
    let home = root.join("home");
    fs::create_dir_all(project.join(".git")).expect("git directory");
    let sessions = home.join(".codex/sessions/2026/09/11");
    fs::create_dir_all(&sessions).expect("session directory");

    // Scanner order is newest lexical name first. This sparse source file
    // recreates a long-lived transcript without putting a large fixture in
    // the repository. Before the fix it stopped the provider before the
    // valid session below was considered.
    let oversized =
        fs::File::create(sessions.join("z-oversized.jsonl")).expect("oversized transcript");
    oversized
        .set_len(MAX_DATABASE_PART_BYTES + 1)
        .expect("sparse transcript length");
    drop(oversized);

    let timestamp = Utc::now().to_rfc3339();
    fs::write(
            sessions.join("a-valid.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":10,\"cached_input_tokens\":2,\"cache_write_input_tokens\":3,\"output_tokens\":4,\"reasoning_output_tokens\":1,\"total_tokens\":14}}}}}}\n",
                project.display()
            ),
        )
        .expect("valid transcript");

    let report = CodingHarnessUsageService::new().report(
        &home,
        "user-1",
        vec![repository(&project)],
        enabled(&["codex"]),
        7,
        UsageProjectionScope::CurrentProject,
    );

    // The later valid session is still counted, and Codex stays Ready: an
    // oversized Codex record is never a token_usage_record, so skipping it
    // hides no usage and must not claim activity may be missing.
    assert_eq!(report.summary.total_tokens, 14);
    let coverage = report.coverage.first().expect("Codex coverage");
    assert_eq!(coverage.state, CoverageState::Ready);
    assert_eq!(coverage.records_admitted, 1);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn report_reads_opencode_cost_from_the_read_only_local_database() {
    let root = temporary_directory("opencode-report");
    let project = root.join("project");
    let home = root.join("home");
    fs::create_dir_all(project.join(".git")).expect("git directory");
    let database_path = home.join(".local/share/opencode/opencode.db");
    fs::create_dir_all(database_path.parent().expect("database parent"))
        .expect("database directory");
    let connection = Connection::open(&database_path).expect("database");
    connection
            .execute_batch(
                "CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT NOT NULL); \
                 CREATE TABLE part(session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);",
            )
            .expect("schema");
    connection
        .execute(
            "INSERT INTO session(id,directory) VALUES(?1,?2)",
            params!["ses_1", project.to_string_lossy()],
        )
        .expect("session");
    connection
            .execute(
                "INSERT INTO part(session_id,time_created,data) VALUES(?1,?2,?3)",
                params![
                    "ses_1",
                    Utc::now().timestamp_millis(),
                    r#"{"type":"step-finish","model":"openai/gpt-5","tokens":{"total":17,"input":10,"output":4,"reasoning":1,"cache":{"read":2,"write":3}},"cost":0.0125,"message":{"content":"private prompt"},"tool_args":{"secret":"private argument"}}"#
                ],
            )
            .expect("part");
    drop(connection);

    let report = CodingHarnessUsageService::new().report(
        &home,
        "user-1",
        vec![repository(&project)],
        enabled(&["opencode"]),
        7,
        UsageProjectionScope::CurrentProject,
    );
    let project_report = report.repositories.first().expect("repository report");
    assert_eq!(project_report.summary.total_tokens, 17);
    assert_eq!(project_report.summary.cost.cost_usd, Some(0.0125));
    assert_eq!(
        project_report.summary.cost.accuracy,
        UsageCostAccuracy::HarnessReported
    );
    assert_eq!(project_report.by_harness[0].harness_id, "opencode");
    assert_eq!(report.models[0].model_id, "openai/gpt-5");
    assert_eq!(report.models[0].display_name, "gpt-5");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn model_session_counts_keep_the_harness_source_identity() {
    let root = temporary_directory("model-session-identities");
    let project = root.join("project");
    fs::create_dir_all(project.join(".git")).expect("git directory");
    let timestamp = Utc::now().timestamp();
    let mut report =
        ReportAccumulator::new(targets(vec![repository(&project)]), 7, timestamp, false);

    for spec in [
        HarnessSpec {
            id: "codex".to_string(),
            display_name: "Codex".to_string(),
        },
        HarnessSpec {
            id: "claude_code".to_string(),
            display_name: "Claude Code".to_string(),
        },
    ] {
        let mut file = FileUsage {
            // Source keys are locally numbered per harness scan. Reusing
            // one here proves model totals retain the harness dimension.
            source_key: 1,
            recorded_cwd: Some(project.clone()),
            current_model: Some("shared-model".to_string()),
            ..FileUsage::default()
        };
        file.record(
            timestamp,
            0,
            ParsedUsage::from_fields(1, 1, 0, 0, 0, Some(2), None),
        );
        report.add_scan(
            spec,
            ProviderScan {
                status: UsageSourceStatus::Available,
                records_read: 1,
                files: vec![file],
            },
            "user-1",
        );
    }

    let finished = report.finish();
    assert_eq!(finished.models[0].sessions_with_usage, 2);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn all_projects_keeps_an_unregistered_workspace_opaque_but_current_project_does_not() {
    let root = temporary_directory("dynamic-targets");
    let project = root.join("my-cool-project");
    let home = root.join("home");
    fs::create_dir_all(project.join(".git")).expect("git directory");
    let sessions = home.join(".codex/sessions/2026/09/09");
    fs::create_dir_all(&sessions).expect("session directory");
    let timestamp = Utc::now().to_rfc3339();
    fs::write(
            sessions.join("rollout.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"{}\"}}}}\n{{\"type\":\"token_usage_record\",\"timestamp\":\"{timestamp}\",\"payload\":{{\"usage\":{{\"input_tokens\":1000,\"cached_input_tokens\":200,\"cache_write_input_tokens\":300,\"output_tokens\":400,\"reasoning_output_tokens\":100,\"total_tokens\":1400}}}}}}\n",
                project.display()
            ),
        )
        .expect("session file");

    // Current Project cannot widen itself based on source metadata.
    let service = CodingHarnessUsageService::new();
    let current = service.report(
        &home,
        "user-1",
        Vec::new(),
        enabled(&["codex"]),
        7,
        UsageProjectionScope::CurrentProject,
    );
    assert!(current.repositories.is_empty());
    assert_eq!(current.summary.total_tokens, 0);
    let coverage = current.coverage.first().expect("codex coverage");
    assert_eq!(coverage.state, CoverageState::NoMatchingProject);
    assert_eq!(coverage.records_examined, 1);
    assert_eq!(coverage.records_admitted, 0);
    assert_eq!(coverage.records_omitted, 1);

    // All Projects may expose the same exact Git identity under a stable,
    // path-free local label. It does not create a repository record.
    let all = service.report(
        &home,
        "user-1",
        Vec::new(),
        enabled(&["codex"]),
        7,
        UsageProjectionScope::AllProjects,
    );
    let observed = all.repositories.first().expect("local workspace report");
    assert_eq!(observed.repository_name, "Local workspace");
    assert!(observed.repository_id.starts_with("observation_"));
    assert_eq!(observed.summary.total_tokens, 1_400);
    let serialized = serde_json::to_string(&all).expect("serialized report");
    assert!(!serialized.contains(&project.to_string_lossy().to_string()));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn unsupported_enabled_usage_is_explicit_coverage() {
    let report = CodingHarnessUsageService::new().report(
        Path::new("/not-used"),
        "user-1",
        Vec::new(),
        enabled(&["droid"]),
        7,
        UsageProjectionScope::AllProjects,
    );
    let coverage = report.coverage.first().expect("Droid coverage");
    assert_eq!(coverage.integration_id, "droid");
    assert_eq!(coverage.state, CoverageState::UnsupportedHistory);
    assert!(report.sources.is_empty());
}
