#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use crate::store::Repository;
use chrono::Utc;
use rusqlite::{params, Connection};

fn test_root(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "exec-session-count-{label}-{}",
        uuid::Uuid::new_v4()
    ))
}

fn test_repository(path: &Path) -> Repository {
    Repository {
        id: "repo-1".to_string(),
        name: "Project".to_string(),
        path: path.to_string_lossy().into_owned(),
        base_branch: "main".to_string(),
        origin: "local".to_string(),
        remote_url: None,
        color: None,
        avatar_url: None,
        created_at: 0,
        updated_at: 0,
    }
}

fn create_git_repo(path: &Path) {
    fs::create_dir_all(path).expect("create project");
    std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(path)
        .status()
        .expect("git init");
}

fn assert_unknown_sessions_not_counted(scan: ProviderScan, provider: &str, project: &Path) {
    let mut report = ReportAccumulator::new(
        targets(vec![test_repository(project)]),
        7,
        Utc::now().timestamp(),
        false,
    );
    let acceptance = report.add_scan(
        HarnessSpec {
            id: provider.to_string(),
            display_name: provider.to_string(),
        },
        scan,
        "user-1",
    );
    assert_eq!(acceptance.admitted_records, 2);
    assert_eq!(acceptance.admitted_sessions, 0);
    let result = report.finish();
    assert_eq!(result.sources[0].sessions_with_usage, 0);
    assert_eq!(result.summary.input_tokens, 22);
}

#[test]
fn copilot_unknown_session_ids_are_excluded_from_reported_session_count() {
    let root = test_root("copilot");
    let home = root.join("home");
    let project = root.join("project");
    create_git_repo(&project);
    let copilot_dir = home.join(".copilot");
    fs::create_dir_all(&copilot_dir).expect("create Copilot dir");
    let conn = Connection::open(copilot_dir.join("session-store.db")).expect("open db");
    conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT)", [])
        .expect("create sessions");
    conn.execute("CREATE TABLE assistant_usage_events (
        id INTEGER PRIMARY KEY, session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, created_at TEXT
    )", []).expect("create events");
    let timestamp = Utc::now().to_rfc3339();
    for index in 0..2 {
        let id = format!("{}{}", "s".repeat(MAX_DATABASE_SESSION_ID_BYTES), index);
        conn.execute(
            "INSERT INTO sessions VALUES (?1, ?2)",
            params![id, project.to_string_lossy()],
        )
        .expect("insert session");
        conn.execute(
            "INSERT INTO assistant_usage_events VALUES (?1, ?2, 'test', 11, 0, 0, 0, 0, ?3)",
            params![index + 1, id, timestamp],
        )
        .expect("insert event");
    }
    drop(conn);

    assert_unknown_sessions_not_counted(
        scan_copilot(&home, Utc::now().timestamp() - 3_600),
        "copilot",
        &project,
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn hermes_unknown_session_ids_are_excluded_from_reported_session_count() {
    let root = test_root("hermes");
    let home = root.join("home");
    let project = root.join("project");
    create_git_repo(&project);
    let hermes_dir = home.join(".hermes");
    fs::create_dir_all(&hermes_dir).expect("create Hermes dir");
    let conn = Connection::open(hermes_dir.join("state.db")).expect("open db");
    conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, git_repo_root TEXT, started_at REAL, model TEXT,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
        reasoning_tokens INTEGER, actual_cost_usd REAL, estimated_cost_usd REAL)", []).expect("create sessions");
    conn.execute(
        "CREATE TABLE session_model_usage (
        session_id TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
        actual_cost_usd REAL, estimated_cost_usd REAL, first_seen REAL, last_seen REAL
    )",
        [],
    )
    .expect("create model usage");
    let timestamp = Utc::now().timestamp();
    for index in 0..2 {
        let id = format!("{}{}", "s".repeat(MAX_DATABASE_SESSION_ID_BYTES), index);
        conn.execute(
            "INSERT INTO sessions VALUES (?1, ?2, NULL, ?3, 'test', 11, 0, 0, 0, 0, NULL, NULL)",
            params![id, project.to_string_lossy(), timestamp as f64],
        )
        .expect("insert session");
        conn.execute("INSERT INTO session_model_usage VALUES (?1, 'test', 11, 0, 0, 0, 0, NULL, NULL, ?2, ?2)",
            params![id, timestamp as f64]).expect("insert model usage");
    }
    drop(conn);

    assert_unknown_sessions_not_counted(
        scan_hermes(&home, Utc::now().timestamp() - 3_600),
        "hermes",
        &project,
    );
    let _ = fs::remove_dir_all(root);
}
