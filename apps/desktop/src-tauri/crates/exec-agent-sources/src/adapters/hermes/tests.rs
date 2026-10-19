use rusqlite::Connection;
use tempfile::tempdir;

use super::identity::make_logical_key;
use super::parse::{read_hermes_db, read_hermes_db_with_cursor};
use crate::contracts::SourceError;
use crate::cursor::SourceCursor;

#[test]
fn test_hermes_logical_key() {
    let key = make_logical_key("session-h", "msg-1");
    assert_eq!(key, "session-h:msg-1");
}

#[test]
fn test_read_hermes_db_timestamp_layout_ordering_and_cursor() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");

    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            timestamp INTEGER NOT NULL
        );
        -- Insert deliberately out of order to verify ASC sorting
        INSERT INTO messages (id, session_id, role, content, timestamp)
        VALUES ('m2', 'sess-1', 'assistant', 'Second message', 1727400010);
        INSERT INTO messages (id, session_id, role, content, timestamp)
        VALUES ('m1', 'sess-1', 'user', 'First message', 1727400000);",
    )
    .unwrap();

    let (trajectories, cursor) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    assert_eq!(trajectories.len(), 1);
    assert_eq!(trajectories[0].native_session_id, "sess-1");
    assert_eq!(trajectories[0].events.len(), 2);
    // Verified ASC order
    assert_eq!(
        trajectories[0].events[0].visible_content.as_deref(),
        Some("First message")
    );
    assert_eq!(
        trajectories[0].events[1].visible_content.as_deref(),
        Some("Second message")
    );

    let high_water = match cursor {
        Some(SourceCursor::SqliteHighWater {
            table,
            last_timestamp,
            ..
        }) => {
            assert_eq!(table, "messages");
            assert_eq!(last_timestamp, 1727400010);
            last_timestamp
        }
        other => panic!("Expected SqliteHighWater cursor, got {other:?}"),
    };

    // Incremental scan with unchanged DB returns no events
    let cursor_ref = SourceCursor::SqliteHighWater {
        table: "messages".into(),
        last_id: 0,
        last_timestamp: high_water,
    };
    let (inc_trajectories, inc_cursor) =
        read_hermes_db_with_cursor(&db_path, Some(&cursor_ref)).unwrap();
    assert!(inc_trajectories.is_empty());
    assert_eq!(inc_cursor, Some(cursor_ref.clone()));

    // Insert new event after high water mark
    conn.execute(
        "INSERT INTO messages (id, session_id, role, content, timestamp)
         VALUES ('m3', 'sess-1', 'user', 'Third message', 1727400020)",
        [],
    )
    .unwrap();

    let (new_trajectories, new_cursor) =
        read_hermes_db_with_cursor(&db_path, Some(&cursor_ref)).unwrap();
    assert_eq!(new_trajectories.len(), 1);
    assert_eq!(new_trajectories[0].events.len(), 1);
    assert_eq!(
        new_trajectories[0].events[0].visible_content.as_deref(),
        Some("Third message")
    );
    match new_cursor {
        Some(SourceCursor::SqliteHighWater { last_timestamp, .. }) => {
            assert_eq!(last_timestamp, 1727400020);
        }
        other => panic!("Expected SqliteHighWater cursor, got {other:?}"),
    }
}

#[test]
fn test_read_hermes_db_created_at_layout_ordering_and_cursor() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");

    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            created_at INTEGER NOT NULL
        );
        -- Insert deliberately out of order
        INSERT INTO messages (id, session_id, role, content, created_at)
        VALUES ('m2', 'sess-a', 'assistant', 'Reply A', 1727400005);
        INSERT INTO messages (id, session_id, role, content, created_at)
        VALUES ('m1', 'sess-a', 'user', 'Prompt A', 1727400001);",
    )
    .unwrap();

    let (trajectories, cursor) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    assert_eq!(trajectories.len(), 1);
    assert_eq!(trajectories[0].native_session_id, "sess-a");
    assert_eq!(
        trajectories[0].events[0].visible_content.as_deref(),
        Some("Prompt A")
    );
    assert_eq!(
        trajectories[0].events[1].visible_content.as_deref(),
        Some("Reply A")
    );

    let high_water = match cursor {
        Some(SourceCursor::SqliteHighWater { last_timestamp, .. }) => last_timestamp,
        other => panic!("Expected SqliteHighWater, got {other:?}"),
    };
    assert_eq!(high_water, 1727400005);

    // Incremental scan
    let cursor_ref = SourceCursor::SqliteHighWater {
        table: "messages".into(),
        last_id: 0,
        last_timestamp: high_water,
    };
    conn.execute(
        "INSERT INTO messages (id, session_id, role, content, created_at)
         VALUES ('m3', 'sess-b', 'user', 'Prompt B', 1727400030)",
        [],
    )
    .unwrap();

    let (trajectories_b, _) = read_hermes_db_with_cursor(&db_path, Some(&cursor_ref)).unwrap();
    assert_eq!(trajectories_b.len(), 1);
    assert_eq!(trajectories_b[0].native_session_id, "sess-b");
    assert_eq!(
        trajectories_b[0].events[0].visible_content.as_deref(),
        Some("Prompt B")
    );
}

#[test]
fn test_read_hermes_db_supports_integer_ids_and_fractional_timestamps() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE messages (
            id INTEGER PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            timestamp REAL NOT NULL
        );
        INSERT INTO messages (id, session_id, role, content, timestamp)
        VALUES (0, 'sess-int', 'system', 'System prompt', 1727400000.25);
        INSERT INTO messages (id, session_id, role, content, timestamp)
        VALUES (1, 'sess-int', 'user', 'Real session message', 1727400000.75);",
    )
    .unwrap();

    let (trajectories, cursor) = read_hermes_db_with_cursor(&db_path, None).unwrap();

    assert_eq!(trajectories.len(), 1);
    assert_eq!(
        trajectories[0].events.len(),
        1,
        "system rows are not conversation"
    );
    assert_eq!(trajectories[0].events[0].logical_key, "sess-int:1");
    assert_eq!(trajectories[0].events[0].occurred_at, 1_727_400_000_750);
    assert!(matches!(cursor, Some(SourceCursor::SqliteHighWater { .. })));

    let (second, _) = read_hermes_db_with_cursor(&db_path, cursor.as_ref()).unwrap();
    assert!(
        second.is_empty(),
        "a fractional timestamp must not be read again on the next scan"
    );
}

#[test]
fn test_read_hermes_db_unsupported_schema() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");

    let conn = Connection::open(&db_path).unwrap();
    // Missing timestamp or created_at column
    conn.execute_batch(
        "CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            sent_time INTEGER NOT NULL
        );",
    )
    .unwrap();

    let result = read_hermes_db(&db_path);
    match result {
        Err(SourceError::UnsupportedSchema(msg)) => {
            assert!(
                msg.contains("timestamp") || msg.contains("created_at"),
                "Error must be actionable: {msg}"
            );
        }
        other => panic!("Expected UnsupportedSchema error, got {other:?}"),
    }

    // Missing required column (e.g. role)
    let db_path2 = tmp.path().join("state2.db");
    let conn2 = Connection::open(&db_path2).unwrap();
    conn2
        .execute_batch(
            "CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            content TEXT,
            timestamp INTEGER NOT NULL
        );",
        )
        .unwrap();

    let result2 = read_hermes_db(&db_path2);
    match result2 {
        Err(SourceError::UnsupportedSchema(msg)) => {
            assert!(
                msg.contains("role"),
                "Error must identify missing column: {msg}"
            );
        }
        other => panic!("Expected UnsupportedSchema error, got {other:?}"),
    }
}

#[test]
fn test_read_hermes_db_invalid_cursor() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");

    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            timestamp INTEGER NOT NULL
        );",
    )
    .unwrap();

    let invalid_cursor = SourceCursor::JsonlOffset {
        file_path: "foo.jsonl".into(),
        byte_offset: 42,
        last_modified: 100,
    };

    let result = read_hermes_db_with_cursor(&db_path, Some(&invalid_cursor));
    match result {
        Err(SourceError::InvalidCursor(msg)) => {
            assert!(msg.contains("SqliteHighWater"));
        }
        other => panic!("Expected InvalidCursor error, got {other:?}"),
    }
}

/// Hermes keeps one row per session in `sessions`, with the folder it ran in, next to its
/// `messages`. This is the shape of a current `state.db`, reduced to the columns used.
fn database_with_sessions(dir: &std::path::Path) -> std::path::PathBuf {
    let db_path = dir.join("state.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            started_at REAL NOT NULL,
            cwd TEXT,
            git_repo_root TEXT,
            title TEXT
        );
        CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            timestamp REAL NOT NULL
        );
        INSERT INTO sessions VALUES ('s-cli', 'cli', 1790616202.3, '/Users/me/Desktop/vox/apps', '/Users/me/Desktop/vox', NULL);
        INSERT INTO sessions VALUES ('s-bare', 'cli', 1790616300.0, NULL, NULL, NULL);
        INSERT INTO sessions VALUES ('s-blank', 'desktop', 1790616400.0, '', '', NULL);
        INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-cli', 'user', 'hi', 1790616202.32);
        INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-bare', 'user', 'hello', 1790616300.5);
        INSERT INTO messages (session_id, role, content, timestamp) VALUES ('s-blank', 'user', 'hey', 1790616400.5);",
    )
    .unwrap();
    db_path
}

#[test]
fn a_sessions_folders_come_from_its_row_in_the_sessions_table() {
    let tmp = tempdir().unwrap();
    let db_path = database_with_sessions(tmp.path());
    let (trajectories, _) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    let by_id = |id: &str| {
        trajectories
            .iter()
            .find(|t| t.native_session_id == id)
            .unwrap()
    };

    let cli = by_id("s-cli");
    assert_eq!(
        cli.project_hint.as_deref(),
        Some("/Users/me/Desktop/vox/apps")
    );
    assert_eq!(
        cli.workspace_paths,
        vec!["/Users/me/Desktop/vox/apps", "/Users/me/Desktop/vox"]
    );
    assert_eq!(
        by_id("s-bare").project_hint,
        None,
        "a session with no folder has no project"
    );
    assert!(
        by_id("s-blank").workspace_paths.is_empty(),
        "empty strings are not folders"
    );
}

#[test]
fn a_database_without_a_sessions_table_still_reads_and_has_no_project() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("state.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT, timestamp INTEGER NOT NULL);
         INSERT INTO messages VALUES ('m1', 'sess-1', 'user', 'hi', 1727400000);",
    )
    .unwrap();
    let (trajectories, _) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    assert_eq!(trajectories.len(), 1);
    assert_eq!(trajectories[0].project_hint, None);
}

/// The four rows of a real Hermes run that read a file, in the shape `state.db` stores them.
/// The call is a JSON column of the assistant row (OpenAI shape, `arguments` a JSON string)
/// and the output is a `tool` row whose content is a JSON document.
fn database_with_a_tool_turn(dir: &std::path::Path) -> std::path::PathBuf {
    let db_path = dir.join("state.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        r#"CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT,
            tool_call_id TEXT,
            tool_calls TEXT,
            tool_name TEXT,
            timestamp REAL NOT NULL
        );
        INSERT INTO messages (session_id, role, content, tool_calls, tool_name, timestamp) VALUES
          ('local-1', 'user', 'Read README.md with your file tool.', NULL, NULL, 1792393424.1),
          ('local-1', 'assistant', '', '[{"id":"call_1","call_id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"README.md\",\"limit\":1}"}}]', NULL, 1792393425.0),
          ('local-1', 'tool', '{"content": "1|# probe", "total_lines": 1, "file_size": 8, "truncated": false}', NULL, 'read_file', 1792393426.0),
          ('local-1', 'assistant', '# probe', NULL, NULL, 1792393427.0);"#,
    )
    .unwrap();
    db_path
}

#[test]
fn a_tool_call_and_its_output_are_recorded_as_tool_events() {
    let tmp = tempdir().unwrap();
    let db_path = database_with_a_tool_turn(tmp.path());
    let (trajectories, _) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    let events = &trajectories[0].events;
    let kinds: Vec<_> = events.iter().map(|e| e.event_kind.as_str()).collect();
    assert_eq!(kinds, ["message", "tool_use", "tool_result", "message"]);

    let call = &events[1];
    assert_eq!(call.tool_name.as_deref(), Some("read_file"));
    assert_eq!(call.visible_content.as_deref(), Some("README.md"));

    // The output is a tool result, so a content level that keeps only what was said drops
    // it. It was stored as ordinary text under the `tool` role, which that level keeps.
    let result = &events[2];
    assert_eq!(result.tool_name.as_deref(), Some("read_file"));
    assert_eq!(result.result_summary.as_deref(), Some("1|# probe"));
    assert_eq!(result.visible_content, None);
    assert_eq!(result.outcome.as_deref(), Some("ok"));

    let keys: std::collections::HashSet<_> = events.iter().map(|e| &e.logical_key).collect();
    assert_eq!(keys.len(), events.len(), "every event has its own key");
}

#[test]
fn an_assistant_row_that_only_calls_a_tool_is_not_an_empty_reply() {
    let tmp = tempdir().unwrap();
    let db_path = database_with_a_tool_turn(tmp.path());
    let (trajectories, _) = read_hermes_db_with_cursor(&db_path, None).unwrap();
    assert!(
        trajectories[0]
            .events
            .iter()
            .all(|e| e.event_kind != "message" || e.visible_content.as_deref() != Some("")),
        "an empty assistant row would count as a visible event"
    );
}
