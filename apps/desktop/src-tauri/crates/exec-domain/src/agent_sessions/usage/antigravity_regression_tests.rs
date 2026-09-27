#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::super::providers::antigravity::db_path;
use super::antigravity_metadata::load_conversation_metadata;
use super::*;
use crate::store::Repository;
use chrono::Utc;
use rusqlite::{params, Connection};

const CONVERSATION_ID: &str = "test-conv-0000-0000-0000-000000000001";

fn test_home(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("exec-antigravity-{label}-{}", uuid::Uuid::new_v4()))
}

fn create_summary_database(home: &Path, workspace_uris: &str) {
    let antigravity_dir = home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&antigravity_dir).expect("create Antigravity dir");
    let conn = Connection::open(antigravity_dir.join("conversation_summaries.db"))
        .expect("open summary db");
    conn.execute(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, last_modified_time TEXT
        )",
        [],
    ).expect("create summary table");
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, 'test', ?2, datetime('now'))",
        params![CONVERSATION_ID, workspace_uris],
    )
    .expect("insert summary");
}

#[test]
fn antigravity_reads_valid_json_after_more_than_one_buffer_of_whitespace() {
    let home = test_home("whitespace-prefix");
    let workspace = std::env::current_dir().expect("current dir");
    let uri = format!(
        "[\"{}\"]",
        url::Url::from_directory_path(&workspace).unwrap()
    );
    create_summary_database(&home, &uri);
    let task_dir = home
        .join(".gemini/antigravity-cli/brain")
        .join(CONVERSATION_ID)
        .join(".system_generated/tasks");
    fs::create_dir_all(&task_dir).expect("create tasks dir");
    let record = format!(
        "{{\"type\":\"token_count\",\"timestamp\":\"{}\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":11,\"output_tokens\":4}}}}}}",
        Utc::now().to_rfc3339()
    );
    let mut content = " ".repeat(16 * 1024);
    content.push_str(&record);
    fs::write(task_dir.join("task-1.log"), content).expect("write task log");

    let scan = scan_antigravity(&home, Utc::now().timestamp() - 3_600);
    assert_eq!(scan.status, UsageSourceStatus::Available);
    assert_eq!(scan.records_read, 1);
    assert_eq!(scan.files[0].total.input_tokens, 11);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn antigravity_rejects_decoded_workspace_paths_over_byte_limit() {
    let home = test_home("path-bound");
    let long_path = format!("file:///{}", "a".repeat(MAX_DATABASE_DIRECTORY_BYTES + 1));
    let uris = format!("[\"{long_path}\"]");
    create_summary_database(&home, &uris);

    let db = db_path(&home);
    let metadata = load_conversation_metadata(&db, Instant::now() + PROVIDER_DEADLINE);
    assert_eq!(
        metadata
            .conversations
            .get(CONVERSATION_ID)
            .and_then(|meta| meta.directory.as_ref()),
        None
    );
    let _ = fs::remove_dir_all(home);
}

#[test]
fn antigravity_history_outside_the_selected_period_is_not_reported_as_absent() {
    let root = test_home("outside-period");
    let home = root.join("home");
    let project = root.join("project");
    fs::create_dir_all(&project).expect("create project");
    let _ = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&project)
        .status();

    let uri = format!(
        "[\"{}\"]",
        url::Url::from_directory_path(&project).expect("project URI")
    );
    create_summary_database(&home, &uri);
    let task_dir = home
        .join(".gemini/antigravity-cli/brain")
        .join(CONVERSATION_ID)
        .join(".system_generated/tasks");
    fs::create_dir_all(&task_dir).expect("create tasks dir");
    let task_file = task_dir.join("task-1.log");
    fs::write(
        &task_file,
        "{\"type\":\"token_count\",\"info\":{\"last_token_usage\":{\"input_tokens\":11,\"output_tokens\":4}}}",
    )
    .expect("write task log");
    File::open(&task_file)
        .expect("open task log")
        .set_times(
            std::fs::FileTimes::new().set_modified(
                std::time::SystemTime::now()
                    .checked_sub(std::time::Duration::from_secs(14 * 24 * 60 * 60))
                    .expect("two weeks ago"),
            ),
        )
        .expect("set task log timestamp");

    let (session_source, usage_source) = super::super::integrations::capabilities("antigravity");
    let integration = EnabledIntegration {
        id: "antigravity".into(),
        display_name: "Antigravity".into(),
        session_source,
        usage_source,
    };
    let service = CodingHarnessUsageService::new();
    let report = service.report(
        &home,
        "user-1",
        vec![Repository {
            id: "repository-1".into(),
            name: "Project".into(),
            path: project.to_string_lossy().into_owned(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 0,
            updated_at: 0,
        }],
        vec![integration.clone()],
        7,
        UsageProjectionScope::AllProjects,
    );

    let coverage = report.coverage.first().expect("Antigravity coverage");
    assert_eq!(
        serde_json::to_value(coverage).expect("serialize coverage")["state"],
        "no_recent_activity"
    );
    assert_eq!(report.summary.total_tokens, 0);

    let older_report = service.report(
        &home,
        "user-1",
        vec![Repository {
            id: "repository-1".into(),
            name: "Project".into(),
            path: project.to_string_lossy().into_owned(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 0,
            updated_at: 0,
        }],
        vec![integration],
        30,
        UsageProjectionScope::AllProjects,
    );
    assert_eq!(older_report.models.len(), 1);
    assert_eq!(older_report.models[0].model_id, "unknown");
    assert_eq!(older_report.models[0].display_name, "Unknown Model");
    assert_eq!(older_report.models[0].summary.total_tokens, 15);

    let _ = fs::remove_dir_all(root);
}
