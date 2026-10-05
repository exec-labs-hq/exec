use super::sessions::{has_usable_timestamp, parse_workspace_directory};
use super::types::MIN_USABLE_UNIX_SECONDS;
use super::*;
use rusqlite::{params, Connection};
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[test]
fn invalid_workspace_uri_never_falls_back_to_home() {
    assert_eq!(
        parse_workspace_directory(r#"["file:///Users/example/Desktop/vox"]"#),
        Some(PathBuf::from("/Users/example/Desktop/vox"))
    );
    assert_eq!(parse_workspace_directory(""), None);
    assert_eq!(
        parse_workspace_directory(r#"["https://example.test/vox"]"#),
        None
    );
    assert_eq!(
        parse_workspace_directory(r#"["file:///Users/example/one", "file:///Users/example/two"]"#),
        None
    );
}

#[test]
fn invalid_timestamp_is_not_session_evidence() {
    assert!(!has_usable_timestamp(0));
    assert!(!has_usable_timestamp(MIN_USABLE_UNIX_SECONDS - 1));
    assert!(has_usable_timestamp(chrono::Utc::now().timestamp()));
}

#[test]
fn validates_session_ids() {
    assert!(validated_session_id("16ad7cc1-f2cd-452c-bb10-e4983f2e54b4").is_some());
    assert!(validated_session_id("--dangerous").is_none());
    assert!(validated_session_id("").is_none());
}

#[test]
fn valid_summaries_are_admitted_while_future_timestamps_are_omitted() {
    let home = std::env::temp_dir().join(format!(
        "exec-antigravity-reader-{}",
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
            "CREATE TABLE conversation_summaries( \
               conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT);",
        )
        .expect("schema");
    let workspace_uri = format!("[\"file://{}\"]", workspace.display());
    connection
        .execute(
            "INSERT INTO conversation_summaries \
             (conversation_id,title,workspace_uris,last_modified_time) \
             VALUES(?1,NULL,?2,datetime('now'))",
            params!["conversation-valid", workspace_uri],
        )
        .expect("valid summary");
    connection
        .execute(
            "INSERT INTO conversation_summaries \
             (conversation_id,title,workspace_uris,last_modified_time) \
             VALUES(?1,NULL,?2,datetime('now', '+1 hour'))",
            params!["conversation-invalid", workspace_uri],
        )
        .expect("future summary");
    drop(connection);

    let read =
        list_sessions(&home, Instant::now() + Duration::from_secs(1)).expect("read summaries");

    assert_eq!(read.examined, 2);
    assert_eq!(read.facts.len(), 1);
    assert_eq!(read.facts[0].session_id, "conversation-valid");
    assert_eq!(read.omitted, 1);
    let _ = std::fs::remove_dir_all(home);
}

#[test]
fn transcript_path_prefers_the_full_log_and_rejects_unsafe_ids() {
    let home = std::env::temp_dir().join(format!("ag-transcript-{}", std::process::id()));
    let id = "00cb858d-53ec-4c3c-a1b1-e120c57069b9";
    let logs = home
        .join(".gemini/antigravity-cli/brain")
        .join(id)
        .join(".system_generated/logs");
    std::fs::create_dir_all(&logs).unwrap();
    assert!(super::transcript_path(&home, id).is_none());
    std::fs::write(logs.join("transcript.jsonl"), "{}").unwrap();
    assert_eq!(
        super::transcript_path(&home, id),
        Some(logs.join("transcript.jsonl"))
    );
    std::fs::write(logs.join("transcript_full.jsonl"), "{}").unwrap();
    assert_eq!(
        super::transcript_path(&home, id),
        Some(logs.join("transcript_full.jsonl"))
    );
    assert!(super::transcript_path(&home, "../escape").is_none());
    std::fs::remove_dir_all(&home).ok();
}
