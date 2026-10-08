#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use rusqlite::{params, Connection};

fn copilot_database(label: &str) -> (PathBuf, Connection) {
    let home = std::env::temp_dir().join(format!("exec-copilot-{label}-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(home.join(".copilot")).expect("create copilot dir");
    let conn = Connection::open(home.join(".copilot/session-store.db")).expect("open test db");
    conn.execute(
        "CREATE TABLE assistant_usage_events (
            id INTEGER PRIMARY KEY, session_id TEXT, model TEXT, input_tokens INTEGER,
            output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
            reasoning_tokens INTEGER, created_at TEXT
        )",
        [],
    )
    .expect("create usage table");
    (home, conn)
}

#[test]
fn copilot_usage_counts_without_any_session_or_directory_row() {
    let (home, conn) = copilot_database("tokens");
    conn.execute(
        "INSERT INTO assistant_usage_events VALUES (1, NULL, 'claude-haiku-4.5', 300, 100, 50, 20, 10, ?1)",
        params![chrono::Utc::now().to_rfc3339()],
    )
    .expect("insert event");
    drop(conn);

    let scan = scan_copilot(&home, 0);

    assert_eq!(scan.status, UsageSourceStatus::Available);
    let total = scan.total_tokens();
    assert_eq!(total.uncached_input, 300);
    assert_eq!(total.cache_read, 50);
    assert_eq!(total.cache_write, 20);
    assert_eq!(total.output, 100);
    assert_eq!(total.reasoning, 10);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn copilot_untimed_usage_marks_the_scan_partial() {
    let (home, conn) = copilot_database("untimed");
    conn.execute(
        "INSERT INTO assistant_usage_events VALUES (1, 's1', 'm', 5, 5, 0, 0, 0, NULL)",
        [],
    )
    .expect("insert event");
    drop(conn);

    let scan = scan_copilot(&home, 0);

    assert_eq!(scan.status, UsageSourceStatus::Partial);
    assert_eq!(scan.total_tokens().processed(), 0);
    let _ = fs::remove_dir_all(home);
}
