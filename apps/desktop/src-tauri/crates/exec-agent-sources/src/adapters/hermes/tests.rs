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
        VALUES (1, 'sess-int', 'user', 'Real session message', 1727400000.75);",
    )
    .unwrap();

    let (trajectories, cursor) = read_hermes_db_with_cursor(&db_path, None).unwrap();

    assert_eq!(trajectories.len(), 1);
    assert_eq!(trajectories[0].events[0].logical_key, "sess-int:1");
    assert_eq!(trajectories[0].events[0].occurred_at, 1_727_400_000_750);
    assert!(matches!(cursor, Some(SourceCursor::SqliteHighWater { .. })));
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
