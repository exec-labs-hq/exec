use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_qwen_file;

#[test]
fn test_qwen_code_logical_key() {
    let key = make_logical_key("session-qw", "ev-123");
    assert_eq!(key, "session-qw:ev-123");
}

#[test]
fn test_parse_qwen_code_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Explain async trait"}"#;
    let row2 = r#"{"id":"2","timestamp":1727400005,"role":"assistant","content":"In Rust, async fn in traits..."}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_qwen_file(temp.path(), "sess-qw-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Explain async trait")
    );
    assert_eq!(traj.title, "Explain async trait");
    assert!(offset > 0);
}

#[test]
fn test_parse_qwen_code_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Start question"}"#;
    let huge = "q".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","content":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","content":"Final answer"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_qwen_file(temp.path(), "sess-qw-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Start question")
    );
    assert_eq!(
        traj.events[1].visible_content.as_deref(),
        Some("Final answer")
    );
    assert!(offset > 0);
}
