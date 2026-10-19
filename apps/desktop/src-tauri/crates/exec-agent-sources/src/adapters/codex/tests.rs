use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_codex_file;

#[test]
fn test_codex_logical_key() {
    let key = make_logical_key("session-1", "ev-42");
    assert_eq!(key, "session-1:ev-42");
}

#[test]
fn test_parse_codex_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 =
        r#"{"id":"1","timestamp":1727400000,"type":"message","role":"user","text":"Run tests"}"#;
    let row2 = r#"{"id":"2","timestamp":1727400010,"type":"tool_call","role":"assistant","tool_name":"exec","text":"cargo test"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_codex_file(temp.path(), "sess-99", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(traj.events[0].visible_content.as_deref(), Some("Run tests"));
    assert_eq!(traj.events[1].tool_name.as_deref(), Some("exec"));
    assert!(offset > 0);
}

#[test]
fn test_parse_codex_file_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 =
        r#"{"id":"1","timestamp":1727400000,"type":"message","role":"user","text":"First line"}"#;
    let huge_text = "a".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge = format!(
        r#"{{"id":"huge","timestamp":1727400005,"type":"message","role":"user","text":"{huge_text}"}}"#
    );
    let row2 =
        r#"{"id":"2","timestamp":1727400010,"type":"message","role":"user","text":"Second line"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_codex_file(temp.path(), "sess-huge", 0).unwrap();
    assert_eq!(
        traj.events.len(),
        2,
        "Oversized record must be safely skipped while retaining valid lines"
    );
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("First line")
    );
    assert_eq!(
        traj.events[1].visible_content.as_deref(),
        Some("Second line")
    );
    let (second, _) = parse_codex_file(temp.path(), "sess-huge", offset).unwrap();
    assert!(
        second.events.is_empty(),
        "resume offset must move past the skipped oversized line"
    );
}

#[test]
fn test_parse_codex_incremental_append_keeps_distinct_keys() {
    let mut temp = NamedTempFile::new().unwrap();
    writeln!(
        temp,
        r#"{{"timestamp":"2026-10-03T17:03:30.000Z","type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"First turn"}}]}}}}"#
    )
    .unwrap();
    let (first, offset) = parse_codex_file(temp.path(), "sess-inc", 0).unwrap();
    writeln!(
        temp,
        r#"{{"timestamp":"2026-10-03T17:03:35.000Z","type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"Second turn"}}]}}}}"#
    )
    .unwrap();
    let (second, _) = parse_codex_file(temp.path(), "sess-inc", offset).unwrap();
    assert_ne!(
        first.events[0].logical_key, second.events[0].logical_key,
        "an appended message without an id must not overwrite the first message's key"
    );
}

#[test]
fn test_parse_codex_file_with_envelope() {
    let mut temp = NamedTempFile::new().unwrap();
    let row_meta = r#"{"timestamp":"2026-09-26T18:41:10.000Z","type":"session_meta","payload":{"cwd":"/Users/test/workspace","session_id":"codex-sess-1"}}"#;
    let row_msg1 = r#"{"timestamp":"2026-09-26T18:41:15.000Z","type":"response_item","payload":{"type":"message","id":"msg1","role":"user","content":[{"type":"input_text","text":"Implement feature"}]}}"#;
    let row_call = r#"{"timestamp":"2026-09-26T18:41:20.000Z","type":"response_item","payload":{"type":"custom_tool_call","id":"ctc1","name":"exec","input":"npm test"}}"#;
    let row_out = r#"{"timestamp":"2026-09-26T18:41:25.000Z","type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"ctc1","output":"all passed"}}"#;
    let row_complete = r#"{"timestamp":"2026-09-26T18:41:30.000Z","type":"event_msg","payload":{"type":"task_complete"}}"#;

    writeln!(temp, "{row_meta}").unwrap();
    writeln!(temp, "{row_msg1}").unwrap();
    writeln!(temp, "{row_call}").unwrap();
    writeln!(temp, "{row_out}").unwrap();
    writeln!(temp, "{row_complete}").unwrap();

    let (traj, offset) = parse_codex_file(temp.path(), "codex-sess-1", 0).unwrap();
    assert_eq!(traj.project_hint.as_deref(), Some("/Users/test/workspace"));
    assert_eq!(
        traj.workspace_paths,
        vec!["/Users/test/workspace".to_string()]
    );
    assert_eq!(traj.outcome, "completed");
    assert_eq!(traj.events.len(), 3);
    assert_eq!(traj.events[0].event_kind, "user");
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Implement feature")
    );
    assert_eq!(traj.events[1].event_kind, "tool_use");
    assert_eq!(traj.events[1].tool_name.as_deref(), Some("exec"));
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("npm test"));
    assert_eq!(traj.events[2].event_kind, "tool_result");
    assert_eq!(traj.events[2].tool_name.as_deref(), Some("exec"));
    assert_eq!(traj.events[2].result_summary.as_deref(), Some("all passed"));
    assert!(offset > 0);
}
