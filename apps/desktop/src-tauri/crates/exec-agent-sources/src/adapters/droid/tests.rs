use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_droid_file;

#[test]
fn test_droid_logical_key() {
    let key = make_logical_key("session-d", "ev-1");
    assert_eq!(key, "session-d:ev-1");
}

#[test]
fn test_parse_droid_drops_thinking() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"1","timestamp":1727400000,"type":"message","sender":"user","message":"Build project"}"#;
    let thinking = r#"{"id":"2","timestamp":1727400001,"type":"thinking","sender":"assistant","message":"Thinking about build..."}"#;
    let row2 = r#"{"id":"3","timestamp":1727400005,"type":"tool_call","sender":"assistant","tool":"build","output":"Build ok"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{thinking}").unwrap();
    writeln!(temp, "{row2}").unwrap();

    let (traj, offset) = parse_droid_file(temp.path(), "sess-dr", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Build project")
    );
    assert_eq!(traj.events[1].tool_name.as_deref(), Some("build"));
    assert!(offset > 0);
}
