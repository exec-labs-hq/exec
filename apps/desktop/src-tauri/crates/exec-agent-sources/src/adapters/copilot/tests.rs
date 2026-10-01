use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_copilot_file;

#[test]
fn test_copilot_logical_key() {
    let key = make_logical_key("session-c", "ev-10");
    assert_eq!(key, "session-c:ev-10");
}

#[test]
fn test_parse_copilot_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"type":"user_prompt","data":{"role":"user","message":"Refactor models"}}"#;
    let row2 = r#"{"id":"2","timestamp":1727400005,"type":"agent_response","data":{"role":"assistant","message":"Models refactored"}}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_copilot_file(temp.path(), "sess-copilot-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Refactor models")
    );
    assert_eq!(traj.title, "Refactor models");
    assert!(offset > 0);
}

#[test]
fn test_parse_copilot_rfc3339_messages_and_tool_activity() {
    let mut temp = NamedTempFile::new().unwrap();
    let user = r#"{"id":"1","timestamp":"2026-09-05T10:39:36.547Z","type":"user.message","data":{"content":"Review the importer"}}"#;
    let call = r#"{"id":"2","timestamp":"2026-09-05T10:39:37.000Z","type":"tool.execution_start","data":{"toolCallId":"call-1","toolName":"read_file","arguments":{"path":"src/main.rs"}}}"#;
    let result = r#"{"id":"3","timestamp":"2026-09-05T10:39:38.000Z","type":"tool.execution_complete","data":{"toolCallId":"call-1","result":{"content":"file contents"}}}"#;

    writeln!(temp, "{user}").unwrap();
    writeln!(temp, "{call}").unwrap();
    writeln!(temp, "{result}").unwrap();

    let (trajectory, _) = parse_copilot_file(temp.path(), "sess-rfc3339", 0).unwrap();

    assert_eq!(trajectory.events.len(), 3);
    assert_eq!(trajectory.events[0].event_kind, "user");
    assert_eq!(trajectory.events[0].occurred_at, 1_788_604_776_547);
    assert_eq!(trajectory.events[1].event_kind, "tool_use");
    assert_eq!(trajectory.events[1].tool_name.as_deref(), Some("read_file"));
    assert_eq!(trajectory.events[2].event_kind, "tool_result");
    assert_eq!(trajectory.events[2].tool_name.as_deref(), Some("read_file"));
    assert_eq!(
        trajectory.events[2].result_summary.as_deref(),
        Some("file contents")
    );
}

#[test]
fn test_parse_copilot_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"type":"message","data":{"role":"user","message":"Valid"}}"#;
    let huge = "c".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge = format!(
        r#"{{"id":"huge","timestamp":1727400001,"type":"message","data":{{"role":"assistant","message":"{huge}"}}}}"#
    );
    let row2 = r#"{"id":"2","timestamp":1727400002,"type":"message","data":{"role":"assistant","message":"Finished"}}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_copilot_file(temp.path(), "sess-copilot-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(traj.events[0].visible_content.as_deref(), Some("Valid"));
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Finished"));
    assert!(offset > 0);
}
