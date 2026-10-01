use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_command_code_file;

#[test]
fn test_command_code_logical_key() {
    let key = make_logical_key("session-cmd", "msg-99");
    assert_eq!(key, "session-cmd:msg-99");
}

#[test]
fn test_parse_command_code_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Deploy to staging"}"#;
    let row2 =
        r#"{"id":"2","timestamp":1727400005,"role":"assistant","content":"Deployed successfully"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_command_code_file(temp.path(), "sess-cmd-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Deploy to staging")
    );
    assert_eq!(traj.title, "Deploy to staging");
    assert!(offset > 0);
}

#[test]
fn test_parse_command_code_nested_rfc3339_message() {
    let mut temp = NamedTempFile::new().unwrap();
    let row = r#"{"type":"message","id":"msg-1","timestamp":"2026-09-05T10:50:56.881Z","message":{"role":"user","content":[{"type":"text","text":"Keep the tests focused"}]}}"#;

    writeln!(temp, "{row}").unwrap();
    let (trajectory, _) = parse_command_code_file(temp.path(), "sess-nested", 0).unwrap();

    assert_eq!(trajectory.events.len(), 1);
    assert_eq!(trajectory.events[0].role.as_deref(), Some("user"));
    assert_eq!(
        trajectory.events[0].visible_content.as_deref(),
        Some("Keep the tests focused")
    );
    assert_eq!(trajectory.events[0].occurred_at, 1_788_605_456_881);
}

#[test]
fn test_parse_command_code_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Short line"}"#;
    let huge = "z".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","content":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","content":"Done"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_command_code_file(temp.path(), "sess-cmd-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Short line")
    );
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Done"));
    assert!(offset > 0);
}
