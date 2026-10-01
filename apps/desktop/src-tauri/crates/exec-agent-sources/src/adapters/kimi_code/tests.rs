use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_kimi_file;

#[test]
fn test_kimi_logical_key() {
    let key = make_logical_key("session-k", "ev-4");
    assert_eq!(key, "session-k:ev-4");
}

#[test]
fn test_parse_kimi_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Summarize logs"}"#;
    let row2 =
        r#"{"id":"2","timestamp":1727400005,"role":"assistant","content":"Summary generated"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_kimi_file(temp.path(), "sess-kimi-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Summarize logs")
    );
    assert_eq!(traj.title, "Summarize logs");
    assert!(offset > 0);
}

#[test]
fn test_parse_kimi_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Quick request"}"#;
    let huge = "k".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","content":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","content":"Done"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_kimi_file(temp.path(), "sess-kimi-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Quick request")
    );
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Done"));
    assert!(offset > 0);
}
