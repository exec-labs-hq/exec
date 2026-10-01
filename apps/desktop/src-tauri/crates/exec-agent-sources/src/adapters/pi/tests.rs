use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_pi_file;

#[test]
fn test_pi_logical_key() {
    let key = make_logical_key("session-10", "item-2");
    assert_eq!(key, "session-10:item-2");
}

#[test]
fn test_parse_pi_file() {
    let mut temp = NamedTempFile::new().unwrap();
    let row1 = r#"{"id":"item-1","timestamp":1727400000,"role":"user","content":"Inspect code"}"#;
    let row2 = r#"{"id":"item-2","timestamp":1727400005,"role":"assistant","content":"Done"}"#;

    writeln!(temp, "{row1}").unwrap();
    writeln!(temp, "{row2}").unwrap();
    let (traj, offset) = parse_pi_file(temp.path(), "sess-pi", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Inspect code")
    );
    assert!(offset > 0);
}

#[test]
fn test_parse_pi_file_with_envelope() {
    let mut temp = NamedTempFile::new().unwrap();
    let row_session = r#"{"type":"session","version":3,"id":"01a071f4","timestamp":"2026-09-05T14:23:32.775Z","cwd":"/Users/test/project"}"#;
    let row_msg1 = r#"{"type":"message","id":"m1","parentId":null,"timestamp":"2026-09-05T14:23:40.074Z","message":{"role":"user","content":[{"type":"text","text":"Check status"}],"timestamp":1788618220070}}"#;
    let row_msg2 = r#"{"type":"message","id":"m2","parentId":"m1","timestamp":"2026-09-05T14:23:42.792Z","message":{"role":"assistant","content":[{"type":"text","text":"Running command"},{"type":"toolCall","id":"tc1","name":"bash","arguments":{"command":"git status"}}],"timestamp":1788618220090}}"#;
    let row_msg3 = r#"{"type":"message","id":"m3","parentId":"m2","timestamp":"2026-09-05T14:23:45.000Z","message":{"role":"toolResult","toolName":"bash","content":[{"type":"text","text":"On branch main"}],"isError":false,"timestamp":1788618220100}}"#;

    writeln!(temp, "{row_session}").unwrap();
    writeln!(temp, "{row_msg1}").unwrap();
    writeln!(temp, "{row_msg2}").unwrap();
    writeln!(temp, "{row_msg3}").unwrap();

    let (traj, offset) = parse_pi_file(temp.path(), "sess-env", 0).unwrap();
    assert_eq!(traj.project_hint.as_deref(), Some("/Users/test/project"));
    assert_eq!(
        traj.workspace_paths,
        vec!["/Users/test/project".to_string()]
    );
    assert_eq!(traj.events.len(), 3);
    assert_eq!(traj.events[0].event_kind, "user");
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Check status")
    );
    assert_eq!(traj.events[1].event_kind, "tool_use");
    assert_eq!(traj.events[1].tool_name.as_deref(), Some("bash"));
    assert_eq!(traj.events[2].event_kind, "tool_result");
    assert_eq!(
        traj.events[2].result_summary.as_deref(),
        Some("On branch main")
    );
    assert_eq!(traj.events[2].outcome.as_deref(), Some("ok"));
    assert!(offset > 0);
}
