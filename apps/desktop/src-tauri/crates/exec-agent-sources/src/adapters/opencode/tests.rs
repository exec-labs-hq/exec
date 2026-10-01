use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_opencode_file;

#[test]
fn test_opencode_logical_key() {
    let key = make_logical_key("session-oc", "ev-42");
    assert_eq!(key, "session-oc:ev-42");
}

#[test]
fn test_parse_opencode_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"type":"message","role":"user","content":"Optimize build script"}"#;
    let row2 = r#"{"id":"2","timestamp":1727400005,"type":"tool_use","role":"assistant","content":"Running cargo check","tool":"cargo","tool_output":"Finished successfully"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_opencode_file(temp.path(), "sess-oc-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Optimize build script")
    );
    assert_eq!(traj.events[1].tool_name.as_deref(), Some("cargo"));
    assert_eq!(
        traj.events[1].result_summary.as_deref(),
        Some("Finished successfully")
    );
    assert_eq!(traj.title, "Optimize build script");
    assert!(offset > 0);
}

#[test]
fn test_parse_opencode_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 =
        r#"{"id":"1","timestamp":1727400000,"type":"message","role":"user","content":"Start"}"#;
    let huge = "o".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge = format!(
        r#"{{"id":"huge","timestamp":1727400001,"type":"message","role":"assistant","content":"{huge}"}}"#
    );
    let row2 =
        r#"{"id":"2","timestamp":1727400002,"type":"message","role":"assistant","content":"End"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_opencode_file(temp.path(), "sess-oc-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(traj.events[0].visible_content.as_deref(), Some("Start"));
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("End"));
    assert!(offset > 0);
}
