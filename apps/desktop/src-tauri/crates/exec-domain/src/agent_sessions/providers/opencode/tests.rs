use super::*;
use rusqlite::{params, Connection};
use std::time::{Duration, Instant};

#[test]
fn session_ids_with_shell_syntax_are_refused() {
    assert!(validated_session_id("ses_abc123").is_some());
    assert!(validated_session_id("--dangerous").is_none());
    assert!(validated_session_id("").is_none());
    assert!(validated_session_id("id with space").is_none());
}

#[test]
fn missing_database_is_an_error_not_a_panic() {
    let home = std::env::temp_dir().join(format!(
        "exec-opencode-missing-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&home).expect("temp home");
    assert!(matches!(
        list_sessions(&home, Instant::now() + Duration::from_secs(1)),
        Err(OpenCodeReadError::Missing)
    ));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn valid_rows_are_admitted_while_future_timestamps_are_omitted() {
    let home = std::env::temp_dir().join(format!(
        "exec-opencode-reader-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let database = db_path(&home);
    std::fs::create_dir_all(database.parent().expect("database parent"))
        .expect("database directory");
    let workspace = home.join("workspace");
    std::fs::create_dir_all(&workspace).expect("workspace");
    let connection = Connection::open(&database).expect("database");
    connection
        .execute_batch(
            "CREATE TABLE session( \
               id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER); \
             CREATE TABLE message(session_id TEXT NOT NULL);",
        )
        .expect("schema");
    connection
        .execute(
            "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
            params![
                "ses_valid",
                workspace.to_string_lossy(),
                chrono::Utc::now().timestamp_millis()
            ],
        )
        .expect("valid session");
    connection
        .execute(
            "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
            params![
                "ses_invalid",
                workspace.to_string_lossy(),
                chrono::Utc::now()
                    .timestamp_millis()
                    .saturating_add(3_600_000)
            ],
        )
        .expect("future session");
    connection
        .execute(
            "INSERT INTO session(id,directory,title,time_updated) VALUES(?1,?2,NULL,?3)",
            params![
                "ses_empty",
                workspace.to_string_lossy(),
                chrono::Utc::now().timestamp_millis()
            ],
        )
        .expect("empty session");
    connection
        .execute(
            "INSERT INTO message(session_id) VALUES(?1),(?2)",
            params!["ses_valid", "ses_invalid"],
        )
        .expect("activity evidence");
    drop(connection);

    let read =
        list_sessions(&home, Instant::now() + Duration::from_secs(1)).expect("read sessions");

    assert_eq!(read.examined, 3);
    assert_eq!(read.facts.len(), 1);
    assert_eq!(read.facts[0].session_id, "ses_valid");
    assert_eq!(read.omitted, 2);
    let _ = std::fs::remove_dir_all(home);
}
