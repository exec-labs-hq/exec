use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use tempfile::tempdir;

use super::discover::detect_primary_root;
use super::parse::read_opencode_db;
use crate::contracts::NormalizedTrajectory;
use crate::cursor::SourceCursor;

/// The tables OpenCode's `opencode.db` uses for conversations, reduced to the columns read.
/// A message's role is in `message.data`; its content is a list of `part` rows whose
/// `data` says what each is: text, reasoning, a tool call with its result, or bookkeeping.
const SCHEMA: &str = "
    CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text,
        directory text NOT NULL, title text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);
    CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL,
        time_updated integer NOT NULL, data text NOT NULL);
    CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL,
        time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
";

fn database(dir: &Path) -> (PathBuf, Connection) {
    let path = dir.join("opencode.db");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(SCHEMA).unwrap();
    (path, conn)
}

fn session(
    conn: &Connection,
    id: &str,
    parent: Option<&str>,
    directory: &str,
    title: &str,
    updated: i64,
) {
    conn.execute(
        "INSERT INTO session VALUES (?1, 'global', ?2, ?3, ?4, 1000, ?5)",
        rusqlite::params![id, parent, directory, title, updated],
    )
    .unwrap();
}

fn message(conn: &Connection, session: &str, id: &str, role: &str, at: i64) {
    let data = format!(r#"{{"role":"{role}","time":{{"created":{at}}}}}"#);
    conn.execute(
        "INSERT INTO message VALUES (?1, ?2, ?3, ?3, ?4)",
        rusqlite::params![id, session, at, data],
    )
    .unwrap();
}

fn part(conn: &Connection, session: &str, message: &str, id: &str, at: i64, data: &str) {
    conn.execute(
        "INSERT INTO part VALUES (?1, ?2, ?3, ?4, ?4, ?5)",
        rusqlite::params![id, message, session, at, data],
    )
    .unwrap();
}

/// One real-shaped session: a prompt, hidden reasoning, a read, a failed edit, an answer.
fn conversation(conn: &Connection) {
    session(
        conn,
        "ses_1",
        None,
        "/Users/me/Desktop/vox",
        "New session - 2026-10-17T19:00:40.817Z",
        5000,
    );
    message(conn, "ses_1", "msg_1", "user", 1000);
    part(
        conn,
        "ses_1",
        "msg_1",
        "prt_1",
        1000,
        r#"{"type":"text","text":"Fix the failing build"}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_1",
        "prt_2",
        1001,
        r##"{"type":"text","text":"<system-reminder>The user opened a file.</system-reminder>","synthetic":true}"##,
    );
    message(conn, "ses_1", "msg_2", "assistant", 2000);
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_3",
        2000,
        r#"{"type":"step-start"}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_4",
        2001,
        r#"{"type":"reasoning","text":"hidden thought"}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_5",
        2002,
        r#"{"type":"text","text":"Let me look."}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_6",
        2003,
        r#"{"type":"tool","tool":"read","callID":"c1","state":{"status":"completed","input":{"filePath":"/Users/me/Desktop/vox/Makefile"},"output":"all:\n\tbuild"}}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_7",
        2004,
        r#"{"type":"tool","tool":"edit","callID":"c2","state":{"status":"error","input":{"filePath":"/Users/me/Desktop/vox/Makefile"},"error":"File not found"}}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_8",
        2005,
        r#"{"type":"step-finish","reason":"stop"}"#,
    );
    part(
        conn,
        "ses_1",
        "msg_2",
        "prt_9",
        2006,
        r#"{"type":"text","text":"It was a typo."}"#,
    );
}

fn scan(
    path: &Path,
    cursor: Option<&SourceCursor>,
) -> (Vec<NormalizedTrajectory>, Option<SourceCursor>) {
    let mut found = Vec::new();
    let next = read_opencode_db(path, cursor, &AtomicBool::new(false), &mut |t| {
        found.push(t);
        Ok(())
    })
    .unwrap();
    (found, next)
}

#[test]
fn reads_the_conversation_from_the_database() {
    let dir = tempdir().unwrap();
    let (path, conn) = database(dir.path());
    conversation(&conn);
    let (found, _) = scan(&path, None);
    assert_eq!(found.len(), 1);
    let summary: Vec<_> = found[0]
        .events
        .iter()
        .map(|e| {
            (
                e.event_kind.as_str(),
                e.visible_content.as_deref().or(e.result_summary.as_deref()),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("user", Some("Fix the failing build")),
            ("assistant", Some("Let me look.")),
            ("tool_use", Some("/Users/me/Desktop/vox/Makefile")),
            ("tool_result", Some("all:\n\tbuild")),
            ("tool_use", Some("/Users/me/Desktop/vox/Makefile")),
            ("tool_result", Some("File not found")),
            ("assistant", Some("It was a typo.")),
        ],
        "reasoning, step markers and injected context are not conversation"
    );
    assert_eq!(found[0].events[2].tool_name.as_deref(), Some("read"));
    assert_eq!(found[0].events[3].outcome.as_deref(), Some("ok"));
    assert_eq!(found[0].events[5].outcome.as_deref(), Some("error"));
}

#[test]
fn the_sessions_directory_is_its_project_and_its_title_is_used_only_when_it_is_real() {
    let dir = tempdir().unwrap();
    let (path, conn) = database(dir.path());
    conversation(&conn);
    let (found, _) = scan(&path, None);
    assert_eq!(
        found[0].project_hint.as_deref(),
        Some("/Users/me/Desktop/vox")
    );
    assert_eq!(found[0].workspace_paths, vec!["/Users/me/Desktop/vox"]);
    assert_eq!(
        found[0].title, "Fix the failing build",
        "the default 'New session - ...' title is a placeholder"
    );

    conn.execute("UPDATE session SET title = 'Build fix'", [])
        .unwrap();
    let (found, _) = scan(&path, None);
    assert_eq!(found[0].title, "Build fix");
}

#[test]
fn sub_sessions_and_sessions_with_no_conversation_are_not_imported() {
    let dir = tempdir().unwrap();
    let (path, conn) = database(dir.path());
    conversation(&conn);
    session(
        &conn,
        "ses_sub",
        Some("ses_1"),
        "/Users/me/Desktop/vox",
        "Sub task",
        6000,
    );
    message(&conn, "ses_sub", "msg_s", "user", 6000);
    part(
        &conn,
        "ses_sub",
        "msg_s",
        "prt_s",
        6000,
        r#"{"type":"text","text":"sub-agent prompt"}"#,
    );
    session(
        &conn,
        "ses_empty",
        None,
        "/Users/me/Desktop/vox",
        "Empty",
        7000,
    );
    let (found, cursor) = scan(&path, None);
    assert_eq!(
        found
            .iter()
            .map(|t| t.native_session_id.as_str())
            .collect::<Vec<_>>(),
        vec!["ses_1"]
    );
    assert!(
        matches!(
            cursor,
            Some(SourceCursor::SqliteHighWater {
                last_timestamp: 7000,
                ..
            })
        ),
        "the cursor moves past sessions that were skipped, so they are not read again"
    );
}

#[test]
fn a_scan_resumes_from_the_cursor_and_rereads_a_session_that_gained_messages() {
    let dir = tempdir().unwrap();
    let (path, conn) = database(dir.path());
    conversation(&conn);
    let (first, cursor) = scan(&path, None);

    let (none, _) = scan(&path, cursor.as_ref());
    assert!(none.is_empty(), "nothing changed since the cursor");

    message(&conn, "ses_1", "msg_3", "user", 8000);
    part(
        &conn,
        "ses_1",
        "msg_3",
        "prt_10",
        8000,
        r#"{"type":"text","text":"Thanks"}"#,
    );
    conn.execute(
        "UPDATE session SET time_updated = 8000 WHERE id = 'ses_1'",
        [],
    )
    .unwrap();
    let (again, _) = scan(&path, cursor.as_ref());
    assert_eq!(again.len(), 1);
    let old_keys: Vec<_> = first[0]
        .events
        .iter()
        .map(|e| e.logical_key.clone())
        .collect();
    let new_keys: Vec<_> = again[0]
        .events
        .iter()
        .map(|e| e.logical_key.clone())
        .collect();
    assert_eq!(
        &new_keys[..old_keys.len()],
        &old_keys[..],
        "events already stored keep their keys"
    );
    assert_eq!(new_keys.len(), old_keys.len() + 1);
}

#[test]
fn a_huge_part_is_cut_in_the_query_and_never_loaded_whole() {
    let dir = tempdir().unwrap();
    let (path, conn) = database(dir.path());
    session(&conn, "ses_big", None, "/Users/me/Desktop/vox", "Big", 1000);
    message(&conn, "ses_big", "msg_b", "assistant", 1000);
    let output = "x".repeat(200_000);
    part(
        &conn,
        "ses_big",
        "msg_b",
        "prt_b",
        1000,
        &format!(
            r#"{{"type":"tool","tool":"bash","state":{{"status":"completed","input":{{"command":"cat big"}},"output":"{output}"}}}}"#
        ),
    );
    let (found, _) = scan(&path, None);
    let result = found[0]
        .events
        .iter()
        .find(|e| e.event_kind == "tool_result")
        .unwrap();
    assert!(result.result_summary.as_deref().unwrap().chars().count() <= 20_000);
}

#[test]
fn a_missing_database_or_an_older_layout_is_not_an_error() {
    let dir = tempdir().unwrap();
    let (none, cursor) = scan(&dir.path().join("opencode.db"), None);
    assert!(none.is_empty() && cursor.is_none());

    let path = dir.path().join("opencode.db");
    Connection::open(&path)
        .unwrap()
        .execute_batch("CREATE TABLE kv (key text);")
        .unwrap();
    let (none, _) = scan(&path, None);
    assert!(none.is_empty());
}

#[test]
fn detection_finds_the_data_directory_under_the_home_directory() {
    let home = tempdir().unwrap();
    let home = home.path().canonicalize().unwrap();
    assert_eq!(detect_primary_root(&home), None);
    let data = home.join(".local").join("share").join("opencode");
    std::fs::create_dir_all(&data).unwrap();
    assert_eq!(detect_primary_root(&home), Some(data));
}
