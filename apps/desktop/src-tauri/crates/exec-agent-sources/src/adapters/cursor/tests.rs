use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_cursor_file;

#[test]
fn test_cursor_logical_key() {
    let key = make_logical_key("session-cur", "cur-1");
    assert_eq!(key, "session-cur:cur-1");
}

#[test]
fn test_parse_cursor_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","text":"Explain async await"}"#;
    let row2 = r#"{"id":"2","timestamp":1727400005,"role":"assistant","text":"Async await transforms code..."}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_cursor_file(temp.path(), "sess-cur-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Explain async await")
    );
    assert_eq!(traj.title, "Explain async await");
    assert!(offset > 0);
}

#[test]
fn test_parse_cursor_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","text":"Small query"}"#;
    let huge = "m".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","text":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","text":"Small response"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_cursor_file(temp.path(), "sess-cur-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Small query")
    );
    assert_eq!(
        traj.events[1].visible_content.as_deref(),
        Some("Small response")
    );
    assert!(offset > 0);
}
