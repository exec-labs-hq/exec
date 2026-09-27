#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::path::{Path, PathBuf};

use chrono::DateTime;
use rusqlite::{params, Connection};

use super::*;
use crate::store::Repository;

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
fn report_reads_antigravity_usage_from_tasks_and_summaries() {
    let root = temporary_directory("antigravity-report");
    let home = root.join("home");
    let project = root.join("project");
    let _ = fs::create_dir_all(&project);
    let _ = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status();

    let antigravity_root = home.join(".gemini/antigravity-cli");
    let conv_id = "test-conv-0000-0000-0000-000000000001";
    let tasks_dir = antigravity_root
        .join("brain")
        .join(conv_id)
        .join(".system_generated/tasks");
    let _ = fs::create_dir_all(&tasks_dir);

    let db_path = antigravity_root.join("conversation_summaries.db");
    let conn = Connection::open(&db_path).expect("opens test db");
    conn.execute(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY,
            title TEXT,
            workspace_uris TEXT,
            last_modified_time TEXT
        )",
        [],
    )
    .expect("creates table");
    let uri = format!("[\"file://{}\"]", project.to_string_lossy());
    conn.execute(
        "INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, last_modified_time)
         VALUES (?1, ?2, ?3, datetime('now'))",
        params![conv_id, "Test Conversation", uri],
    )
    .expect("inserts row");
    drop(conn);

    let task_file = tasks_dir.join("task-1.log");
    let task_content = concat!(
        "{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":100,\"cached_input_tokens\":10,",
        "\"cache_write_input_tokens\":5,\"output_tokens\":20,\"reasoning_output_tokens\":8,\"total_tokens\":120},",
        "\"last_token_usage\":{\"input_tokens\":100,\"cached_input_tokens\":10,\"cache_write_input_tokens\":5,",
        "\"output_tokens\":20,\"reasoning_output_tokens\":8,\"total_tokens\":120},\"model\":\"gemini-2.5-pro\"}}\n",
        "{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":250,\"cached_input_tokens\":60,",
        "\"cache_write_input_tokens\":15,\"output_tokens\":50,\"reasoning_output_tokens\":18,\"total_tokens\":300},",
        "\"last_token_usage\":{\"input_tokens\":150,\"cached_input_tokens\":50,\"cache_write_input_tokens\":10,",
        "\"output_tokens\":30,\"reasoning_output_tokens\":10,\"total_tokens\":180},\"model\":\"gemini-2.5-pro\"}}\n"
    );
    fs::write(&task_file, task_content).expect("writes task log");

    let repo = repository(&project);
    let service = CodingHarnessUsageService::new();
    let mut antigravity = enabled(&["antigravity"]);
    antigravity[0].display_name = "Antigravity".to_string();
    let report = service.report(
        &home,
        "user-1",
        vec![repo],
        antigravity,
        7,
        UsageProjectionScope::AllProjects,
    );

    assert_eq!(report.summary.input_tokens, 250);
    assert_eq!(report.summary.output_tokens, 50);
    assert_eq!(report.summary.cached_read_tokens, 60);
    assert_eq!(report.summary.cached_write_tokens, 15);
    assert_eq!(report.summary.reasoning_tokens, 18);
    assert_eq!(report.summary.total_tokens, 300);
    assert_eq!(report.models.len(), 1);
    assert_eq!(report.models[0].model_id, "gemini-2.5-pro");
    assert_eq!(report.models[0].harnesses, vec!["Antigravity"]);
    assert_eq!(report.models[0].summary.total_tokens, 300);

    let coverage = report.coverage.first().expect("Antigravity coverage");
    assert_eq!(coverage.integration_id, "antigravity");
    assert_eq!(coverage.state, CoverageState::Ready);
    assert_eq!(coverage.records_examined, 2);
    assert_eq!(coverage.records_admitted, 2);

    let _ = fs::remove_dir_all(root);
}

#[test]
fn command_code_jsonl_scanner_parses_session_and_messages() {
    let root = temporary_directory("command-code-test");
    let home = root.join("home");
    let proj_dir = home.join(".commandcode/projects/test-proj");
    fs::create_dir_all(&proj_dir).expect("create proj dir");

    let session_file = proj_dir.join("test-session.jsonl");
    let content = "{\"type\":\"session\",\"version\":3,\"id\":\"c1\",\"timestamp\":\"2026-09-05T10:00:00Z\",\"cwd\":\"/path/to/project\"}\n\
{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"2026-09-05T10:01:00Z\",\"message\":{\"role\":\"assistant\",\"model\":\"command-r-plus\",\"usage\":{\"input_tokens\":500,\"output_tokens\":100,\"cache_read_input_tokens\":50,\"cache_write_input_tokens\":20,\"reasoning_output_tokens\":10}}}\n";
    fs::write(&session_file, content).expect("write session file");

    let cutoff = DateTime::parse_from_rfc3339("2026-09-01T00:00:00Z")
        .unwrap()
        .timestamp();
    let scan = scan_jsonl_provider(
        home.join(".commandcode/projects"),
        JsonlProvider::CommandCode,
        cutoff,
    );
    assert_eq!(scan.status, UsageSourceStatus::Available);
    assert_eq!(scan.records_read, 1);
    assert_eq!(scan.files.len(), 1);
    let file = &scan.files[0];
    assert_eq!(file.total.input_tokens, 500);
    assert_eq!(file.total.output_tokens, 100);
    assert_eq!(file.total.cached_read_tokens, 50);
    assert_eq!(file.total.cached_write_tokens, 20);
    assert_eq!(file.total.reasoning_tokens, 10);
    assert_eq!(file.total.total_tokens, 600);
    assert_eq!(file.current_model.as_deref(), Some("command-r-plus"));

    let _ = fs::remove_dir_all(root);
}

#[test]
fn command_code_malformed_timestamp_marks_partial() {
    let root = temporary_directory("command-code-malformed-ts");
    let home = root.join("home");
    let proj_dir = home.join(".commandcode/projects/test-proj");
    fs::create_dir_all(&proj_dir).expect("create proj dir");

    let session_file = proj_dir.join("test-session.jsonl");
    let content = "{\"type\":\"session\",\"version\":3,\"id\":\"c1\",\"timestamp\":\"2026-09-05T10:00:00Z\",\"cwd\":\"/path/to/project\"}\n\
{\"type\":\"message\",\"id\":\"m1\",\"timestamp\":\"NOT-A-VALID-DATE\",\"message\":{\"role\":\"assistant\",\"model\":\"command-r-plus\",\"usage\":{\"input_tokens\":500,\"output_tokens\":100}}}\n";
    fs::write(&session_file, content).expect("write session file");

    let cutoff = DateTime::parse_from_rfc3339("2026-09-01T00:00:00Z")
        .unwrap()
        .timestamp();
    let scan = scan_jsonl_provider(
        home.join(".commandcode/projects"),
        JsonlProvider::CommandCode,
        cutoff,
    );
    assert_eq!(scan.status, UsageSourceStatus::Partial);

    let _ = fs::remove_dir_all(root);
}

#[test]
fn report_reads_copilot_usage_and_attributes_to_repository() {
    let root = temporary_directory("copilot-report-test");
    let home = root.join("home");
    let project = root.join("project");
    fs::create_dir_all(&project).expect("create project");
    let _ = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status();

    let copilot_dir = home.join(".copilot");
    fs::create_dir_all(&copilot_dir).expect("create copilot dir");
    let db_path = copilot_dir.join("session-store.db");
    let conn = Connection::open(&db_path).expect("open test db");
    conn.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, created_at TEXT)",
        [],
    )
    .expect("create sessions table");
    conn.execute(
        "CREATE TABLE assistant_usage_events (
            id INTEGER PRIMARY KEY,
            session_id TEXT,
            model TEXT,
            input_tokens INTEGER,
            output_tokens INTEGER,
            cache_read_tokens INTEGER,
            cache_write_tokens INTEGER,
            reasoning_tokens INTEGER,
            created_at TEXT
        )",
        [],
    )
    .expect("create usage table");

    let cwd_str = project.to_str().unwrap();
    conn.execute(
        "INSERT INTO sessions (id, cwd, repository, created_at) VALUES ('s1', ?1, 'test-repo', '2026-09-05T10:00:00Z')",
        params![cwd_str],
    ).expect("insert session");
    conn.execute(
        "INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, created_at)
         VALUES (1, 's1', 'claude-haiku-4.5', 300, 100, 50, 20, 10, '2026-09-05T10:01:00Z')",
        [],
    ).expect("insert event");
    drop(conn);

    let service = CodingHarnessUsageService::new();
    let report = service.report(
        &home,
        "user-1",
        Vec::new(),
        enabled(&["copilot"]),
        365,
        UsageProjectionScope::AllProjects,
    );

    let coverage = report.coverage.first().expect("copilot coverage");
    assert_eq!(coverage.integration_id, "copilot");
    assert_eq!(coverage.state, CoverageState::Ready);
    assert_eq!(coverage.records_admitted, 1);
    assert_eq!(report.summary.input_tokens, 300);
    assert_eq!(report.summary.output_tokens, 100);
    assert_eq!(report.summary.total_tokens, 400);

    let _ = fs::remove_dir_all(root);
}
