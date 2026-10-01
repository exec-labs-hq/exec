use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::identity::make_logical_key;
use super::parse::parse_claude_file;

#[test]
fn test_claude_logical_key() {
    let key = make_logical_key("session-cc", "msg-123");
    assert_eq!(key, "session-cc:msg-123");
}

#[test]
fn test_parse_claude_file_with_tools_and_project() {
    let tmp = tempdir().unwrap();
    let proj_dir = tmp.path().join("my-project");
    fs::create_dir_all(&proj_dir).unwrap();
    let session_file = proj_dir.join("session_1.jsonl");

    let row_system =
        r#"{"id":"0","timestamp":1727400000,"type":"system","content":"System instructions"}"#;
    let row_user = r#"{"id":"1","timestamp":1727400001,"type":"message","role":"user","content":"Optimize sql query"}"#;
    let row_assistant = r#"{"id":"2","timestamp":1727400005,"type":"message","role":"assistant","content":"Running explain..."}"#;
    let row_tool = r#"{"id":"3","timestamp":1727400010,"type":"tool_call","role":"assistant","tool_use":{"name":"bash","input":"EXPLAIN"}}"#;

    let mut f = fs::File::create(&session_file).unwrap();
    writeln!(f, "{row_system}").unwrap();
    writeln!(f, "{row_user}").unwrap();
    writeln!(f, "{row_assistant}").unwrap();
    writeln!(f, "{row_tool}").unwrap();

    let (traj, offset) = parse_claude_file(&session_file, "session_1", 0).unwrap();
    assert_eq!(traj.events.len(), 3, "System messages should be dropped");
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Optimize sql query")
    );
    assert_eq!(traj.events[2].tool_name.as_deref(), Some("bash"));
    assert_eq!(traj.project_hint.as_deref(), Some("my-project"));
    assert!(offset > 0);
}

#[test]
fn test_parse_claude_file_skips_oversized_line() {
    let tmp = tempdir().unwrap();
    let session_file = tmp.path().join("session_huge.jsonl");
    let mut f = fs::File::create(&session_file).unwrap();

    let row1 =
        r#"{"id":"1","timestamp":1727400000,"type":"message","role":"user","content":"Hello"}"#;
    let huge_content = "x".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 2048);
    let row_huge = format!(
        r#"{{"id":"huge","timestamp":1727400001,"type":"message","role":"assistant","content":"{huge_content}"}}"#
    );
    let row2 = r#"{"id":"2","timestamp":1727400002,"type":"message","role":"assistant","content":"World"}"#;

    writeln!(f, "{row1}").unwrap();
    writeln!(f, "{row_huge}").unwrap();
    writeln!(f, "{row2}").unwrap();

    let (traj, offset) = parse_claude_file(&session_file, "session_huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(traj.events[0].visible_content.as_deref(), Some("Hello"));
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("World"));
    assert!(offset > 0);
}
