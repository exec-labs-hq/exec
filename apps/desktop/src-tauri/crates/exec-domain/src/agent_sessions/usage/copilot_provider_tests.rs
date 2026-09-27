#![allow(clippy::expect_used, clippy::unwrap_used)]

use super::*;

#[test]
fn scan_copilot_parses_sqlite_records_accurately() {
    let home = std::env::temp_dir().join(format!("copilot-test-{}", uuid::Uuid::new_v4()));
    let directory = home.join(".copilot");
    fs::create_dir_all(&directory).expect("create test directory");
    let path = directory.join("session-store.db");
    let connection = Connection::open(&path).expect("open test database");
    connection
        .execute(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, created_at TEXT)",
            [],
        )
        .expect("create sessions table");
    connection
        .execute(
            "CREATE TABLE assistant_usage_events (
                id INTEGER PRIMARY KEY, session_id TEXT, model TEXT,
                input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
                cache_write_tokens INTEGER, reasoning_tokens INTEGER, created_at TEXT
            )",
            [],
        )
        .expect("create events table");
    let cwd = std::env::current_dir().expect("current directory");
    connection
        .execute(
            "INSERT INTO sessions (id, cwd, repository, created_at) \
             VALUES ('s1', ?1, 'vox', '2026-09-05T10:00:00Z')",
            params![cwd.to_string_lossy()],
        )
        .expect("insert session");
    for (id, input, output, cache_read, cache_write, reasoning, timestamp) in [
        (1, 100, 50, 20, 10, 5, "2026-09-05T10:01:00Z"),
        (2, 200, 80, 50, 15, 10, "2026-09-05T10:02:00Z"),
    ] {
        connection
            .execute(
                "INSERT INTO assistant_usage_events VALUES (?1, 's1', 'claude-haiku-4.5', \
                 ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id,
                    input,
                    output,
                    cache_read,
                    cache_write,
                    reasoning,
                    timestamp
                ],
            )
            .expect("insert event");
    }
    connection
        .execute(
            "INSERT INTO assistant_usage_events VALUES (99, 's1', 'test', 999, 999, 0, 0, 0, \
             '2024-01-01T00:00:00Z')",
            [],
        )
        .expect("insert old event");
    drop(connection);

    let cutoff = DateTime::parse_from_rfc3339("2026-09-01T00:00:00Z")
        .expect("parse cutoff")
        .timestamp();
    let scan = scan_copilot(&home, cutoff);
    assert_eq!(scan.status, UsageSourceStatus::Available);
    assert_eq!(scan.records_read, 2);
    assert_eq!(scan.files.len(), 1);
    let total = &scan.files[0].total;
    assert_eq!(total.input_tokens, 300);
    assert_eq!(total.output_tokens, 130);
    assert_eq!(total.cached_read_tokens, 70);
    assert_eq!(total.cached_write_tokens, 25);
    assert_eq!(total.reasoning_tokens, 15);
    assert_eq!(total.total_tokens, 430);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn scan_copilot_marks_untimed_usage_partial() {
    let home = std::env::temp_dir().join(format!("copilot-untimed-{}", uuid::Uuid::new_v4()));
    let directory = home.join(".copilot");
    fs::create_dir_all(&directory).expect("create test directory");
    let connection = Connection::open(directory.join("session-store.db")).expect("open database");
    connection
        .execute_batch(
            "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT); \
             CREATE TABLE assistant_usage_events (
                id INTEGER PRIMARY KEY, session_id TEXT, model TEXT, input_tokens INTEGER,
                output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
                reasoning_tokens INTEGER, created_at TEXT
             );",
        )
        .expect("create schema");
    let cwd = std::env::current_dir().expect("current directory");
    connection
        .execute(
            "INSERT INTO sessions VALUES ('s1', ?1)",
            params![cwd.to_string_lossy()],
        )
        .expect("insert session");
    connection
        .execute(
            "INSERT INTO assistant_usage_events VALUES (1, 's1', 'test', 12, 0, 0, 0, 0, NULL)",
            [],
        )
        .expect("insert untimed event");
    drop(connection);

    let scan = scan_copilot(&home, Utc::now().timestamp() - 3_600);
    assert_eq!(scan.status, UsageSourceStatus::Partial);
    assert_eq!(scan.records_read, 0);
    assert!(scan.files.is_empty());
    let _ = fs::remove_dir_all(home);
}
