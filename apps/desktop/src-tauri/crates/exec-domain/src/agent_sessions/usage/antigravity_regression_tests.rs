#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use chrono::Utc;
use rusqlite::{params, Connection};

const CONVERSATION_ID: &str = "test-conv-0000-0000-0000-000000000001";

fn test_home(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("exec-antigravity-{label}-{}", uuid::Uuid::new_v4()))
}

/// A summary database is optional context: it only supplies a fallback timestamp.
fn create_summary_database(home: &Path) {
    let antigravity_dir = home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&antigravity_dir).expect("create Antigravity dir");
    let conn = Connection::open(antigravity_dir.join("conversation_summaries.db"))
        .expect("open summary db");
    conn.execute(
        "CREATE TABLE conversation_summaries (
            conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, last_modified_time TEXT
        )",
        [],
    )
    .expect("create summary table");
    conn.execute(
        "INSERT INTO conversation_summaries VALUES (?1, 'test', NULL, datetime('now'))",
        params![CONVERSATION_ID],
    )
    .expect("insert summary");
}

fn task_directory(home: &Path) -> PathBuf {
    let directory = home
        .join(".gemini/antigravity-cli/brain")
        .join(CONVERSATION_ID)
        .join(".system_generated/tasks");
    fs::create_dir_all(&directory).expect("create tasks dir");
    directory
}

#[test]
fn antigravity_reads_valid_json_after_more_than_one_buffer_of_whitespace() {
    let home = test_home("whitespace-prefix");
    create_summary_database(&home);
    let record = format!(
        "{{\"type\":\"token_count\",\"timestamp\":\"{}\",\"info\":{{\"last_token_usage\":{{\"input_tokens\":11,\"output_tokens\":4}}}}}}",
        Utc::now().to_rfc3339()
    );
    let mut content = " ".repeat(16 * 1024);
    content.push_str(&record);
    fs::write(task_directory(&home).join("task-1.log"), content).expect("write task log");

    let scan = scan_antigravity(&home, Utc::now().timestamp() - 3_600);

    assert_eq!(scan.status, UsageSourceStatus::Available);
    assert_eq!(scan.total_tokens().processed(), 15);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn antigravity_splits_cached_input_out_of_input() {
    let home = test_home("cache-split");
    create_summary_database(&home);
    let record = format!(
        "{{\"type\":\"token_count\",\"timestamp\":\"{}\",\"info\":{{\"model\":\"gemini-2.5-pro\",\"last_token_usage\":{{\"input_tokens\":100,\"cached_input_tokens\":60,\"cache_write_input_tokens\":10,\"output_tokens\":20,\"reasoning_output_tokens\":8}}}}}}",
        Utc::now().to_rfc3339()
    );
    fs::write(task_directory(&home).join("task-1.log"), record).expect("write task log");

    let total = scan_antigravity(&home, Utc::now().timestamp() - 3_600).total_tokens();

    assert_eq!(total.uncached_input, 30);
    assert_eq!(total.cache_read, 60);
    assert_eq!(total.cache_write, 10);
    assert_eq!(total.output, 20);
    assert_eq!(total.reasoning, 8);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn antigravity_history_outside_the_selected_period_is_read_only_when_it_is_in_period() {
    let home = test_home("outside-period");
    create_summary_database(&home);
    let task_file = task_directory(&home).join("task-1.log");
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

    let week = scan_antigravity(&home, Utc::now().timestamp() - 7 * 86_400);
    assert_eq!(week.status, UsageSourceStatus::Available);
    assert_eq!(week.total_tokens().processed(), 0);

    // A log with no timestamps is dated by its file's last write.
    let month = scan_antigravity(&home, Utc::now().timestamp() - 30 * 86_400);
    assert_eq!(month.total_tokens().processed(), 15);
    assert_eq!(
        month.files[0]
            .buckets
            .keys()
            .next()
            .map(|(_, model)| model.as_str()),
        Some("unknown")
    );
    let _ = fs::remove_dir_all(home);
}
