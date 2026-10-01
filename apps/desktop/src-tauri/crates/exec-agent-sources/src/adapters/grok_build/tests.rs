use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_grok_file;

#[test]
fn test_grok_logical_key() {
    let key = make_logical_key("session-g", "g-1");
    assert_eq!(key, "session-g:g-1");
}

#[test]
fn test_parse_grok_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","text":"Build rust backend"}"#;
    let row2 =
        r#"{"id":"2","timestamp":1727400005,"role":"assistant","text":"Cargo build completed"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_grok_file(temp.path(), "sess-grok-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Build rust backend")
    );
    assert_eq!(traj.title, "Build rust backend");
    assert!(offset > 0);
}

#[test]
fn test_parse_grok_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","text":"Normal"}"#;
    let huge = "g".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","text":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","text":"Finished"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_grok_file(temp.path(), "sess-grok-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(traj.events[0].visible_content.as_deref(), Some("Normal"));
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Finished"));
    assert!(offset > 0);
}
