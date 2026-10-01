use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_prime_file;

#[test]
fn test_prime_agent_logical_key() {
    let key = make_logical_key("session-pa", "ev-99");
    assert_eq!(key, "session-pa:ev-99");
}

#[test]
fn test_parse_prime_agent_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 =
        r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Draft migration plan"}"#;
    let row2 = r#"{"id":"2","timestamp":1727400005,"role":"assistant","content":"Plan generated"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_prime_file(temp.path(), "sess-pa-1", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Draft migration plan")
    );
    assert_eq!(traj.title, "Draft migration plan");
    assert!(offset > 0);
}

#[test]
fn test_parse_prime_agent_skips_oversized_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"role":"user","content":"Initial prompt"}"#;
    let huge = "p".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 1024);
    let row_huge =
        format!(r#"{{"id":"huge","timestamp":1727400001,"role":"assistant","content":"{huge}"}}"#);
    let row2 = r#"{"id":"2","timestamp":1727400002,"role":"assistant","content":"Next step"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row_huge}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_prime_file(temp.path(), "sess-pa-huge", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Initial prompt")
    );
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Next step"));
    assert!(offset > 0);
}
