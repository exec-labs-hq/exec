#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use chrono::Utc;
use rusqlite::{params, Connection};

fn test_home(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("exec-hermes-{label}-{}", uuid::Uuid::new_v4()))
}

fn create_sessions_table(conn: &Connection) {
    conn.execute(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, git_repo_root TEXT, \
         started_at REAL, model TEXT, input_tokens INTEGER, output_tokens INTEGER, \
         cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, \
         actual_cost_usd REAL, estimated_cost_usd REAL)",
        [],
    )
    .expect("create sessions table");
}

struct SessionUsageFixture {
    started_at: i64,
    input: i64,
    output: i64,
    cache_read: i64,
    reasoning: i64,
}

fn insert_session(conn: &Connection, id: &str, cwd: &Path, usage: SessionUsageFixture) {
    conn.execute(
        "INSERT INTO sessions (id, cwd, started_at, model, input_tokens, output_tokens, \
         cache_read_tokens, cache_write_tokens, reasoning_tokens) \
         VALUES (?1, ?2, ?3, 'test-model', ?4, ?5, ?6, 0, ?7)",
        params![
            id,
            cwd.to_string_lossy(),
            usage.started_at as f64,
            usage.input,
            usage.output,
            usage.cache_read,
            usage.reasoning
        ],
    )
    .expect("insert session");
}

#[test]
fn hermes_cumulative_route_crossing_cutoff_is_omitted_as_partial() {
    let home = test_home("crossing-window");
    let hermes_dir = home.join(".hermes");
    fs::create_dir_all(&hermes_dir).expect("create Hermes dir");
    let conn = Connection::open(hermes_dir.join("state.db")).expect("open test db");
    create_sessions_table(&conn);
    let cwd = std::env::current_dir().expect("current dir");
    let now = Utc::now().timestamp();
    let cutoff = now - 3_600;
    insert_session(
        &conn,
        "crossing",
        &cwd,
        SessionUsageFixture {
            started_at: cutoff - 10_000,
            input: 900,
            output: 100,
            cache_read: 0,
            reasoning: 0,
        },
    );
    conn.execute(
        "CREATE TABLE session_model_usage (
            session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
            cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
            actual_cost_usd REAL, estimated_cost_usd REAL, first_seen REAL, last_seen REAL
        )",
        [],
    )
    .expect("create model usage table");
    conn.execute(
        "INSERT INTO session_model_usage VALUES ('crossing', 'test-model', 900, 100, 0, 0, 0, NULL, NULL, ?1, ?2)",
        params![(cutoff - 30) as f64, (now - 10) as f64],
    ).expect("insert cumulative route row");
    drop(conn);

    let scan = scan_hermes(&home, cutoff);
    assert_eq!(scan.status, UsageSourceStatus::Partial);
    assert_eq!(scan.total_tokens().processed(), 0);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn hermes_legacy_summary_before_cutoff_is_not_silently_complete() {
    let home = test_home("legacy-window");
    let hermes_dir = home.join(".hermes");
    fs::create_dir_all(&hermes_dir).expect("create Hermes dir");
    let conn = Connection::open(hermes_dir.join("state.db")).expect("open test db");
    create_sessions_table(&conn);
    let cwd = std::env::current_dir().expect("current dir");
    let now = Utc::now().timestamp();
    let cutoff = now - 3_600;
    insert_session(
        &conn,
        "legacy",
        &cwd,
        SessionUsageFixture {
            started_at: cutoff - 10_000,
            input: 900,
            output: 100,
            cache_read: 0,
            reasoning: 0,
        },
    );
    drop(conn);

    let scan = scan_hermes(&home, cutoff);
    assert_eq!(scan.status, UsageSourceStatus::Partial);
    assert_eq!(scan.total_tokens().processed(), 0);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn hermes_cache_only_usage_is_retained() {
    let home = test_home("cache-only");
    let hermes_dir = home.join(".hermes");
    fs::create_dir_all(&hermes_dir).expect("create Hermes dir");
    let conn = Connection::open(hermes_dir.join("state.db")).expect("open test db");
    create_sessions_table(&conn);
    let cwd = std::env::current_dir().expect("current dir");
    let now = Utc::now().timestamp();
    insert_session(
        &conn,
        "cache-only",
        &cwd,
        SessionUsageFixture {
            started_at: now - 10,
            input: 0,
            output: 0,
            cache_read: 240,
            reasoning: 40,
        },
    );
    create_model_usage_table(&conn);
    insert_model_usage(
        &conn,
        "cache-only",
        ModelUsageFixture {
            timestamp: now - 10,
            input: 0,
            output: 0,
            cache_read: 240,
            cache_write: 0,
            reasoning: 40,
            cost: Some(0.0004),
        },
    );
    drop(conn);

    let scan = scan_hermes(&home, now - 3_600);
    assert_eq!(scan.status, UsageSourceStatus::Partial);
    let total = scan.total_tokens();
    assert_eq!(total.cache_read, 240);
    // Reasoning is a subset of output, so it cannot exceed the (zero) output.
    assert_eq!(total.reasoning, 0);
    let bucket = scan.files[0].buckets.values().next().expect("one bucket");
    assert_eq!(bucket.reported_cost_microusd, 400);
    let _ = fs::remove_dir_all(home);
}

#[test]
fn hermes_usage_without_route_timestamps_marks_scan_partial() {
    let home = test_home("missing-route-timestamps");
    let hermes_dir = home.join(".hermes");
    fs::create_dir_all(&hermes_dir).expect("create Hermes dir");
    let conn = Connection::open(hermes_dir.join("state.db")).expect("open test db");
    create_sessions_table(&conn);
    let cwd = std::env::current_dir().expect("current dir");
    let now = Utc::now().timestamp();
    insert_session(
        &conn,
        "missing-times",
        &cwd,
        SessionUsageFixture {
            started_at: now,
            input: 0,
            output: 0,
            cache_read: 0,
            reasoning: 0,
        },
    );
    create_model_usage_table(&conn);
    conn.execute(
        "INSERT INTO session_model_usage VALUES ('missing-times', 'test-model', 12, 0, 0, 0, 0, NULL, NULL, NULL, NULL)",
        [],
    )
    .expect("insert untimed usage row");
    drop(conn);

    let scan = scan_hermes(&home, now - 3_600);
    assert_eq!(scan.status, UsageSourceStatus::Partial);
    assert_eq!(scan.total_tokens().processed(), 0);
    let _ = fs::remove_dir_all(home);
}

fn create_model_usage_table(conn: &Connection) {
    conn.execute(
        "CREATE TABLE session_model_usage (
            session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
            cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
            actual_cost_usd REAL, estimated_cost_usd REAL, first_seen REAL, last_seen REAL
        )",
        [],
    )
    .expect("create model usage table");
}

struct ModelUsageFixture {
    timestamp: i64,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    reasoning: i64,
    cost: Option<f64>,
}

fn insert_model_usage(conn: &Connection, id: &str, usage: ModelUsageFixture) {
    conn.execute(
        "INSERT INTO session_model_usage VALUES (?1, 'test-model', ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?8)",
        params![
            id,
            usage.input,
            usage.output,
            usage.cache_read,
            usage.cache_write,
            usage.reasoning,
            usage.cost,
            usage.timestamp as f64
        ],
    ).expect("insert model usage");
}
