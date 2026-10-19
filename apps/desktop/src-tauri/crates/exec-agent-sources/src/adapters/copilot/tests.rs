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
    let (second, _) = parse_copilot_file(temp.path(), "sess-copilot-huge", offset).unwrap();
    assert!(
        second.events.is_empty(),
        "resume offset must move past the skipped oversized line"
    );
}

/// `session.start` is the first row Copilot writes. It names where the session ran, which
/// is the only place the project can come from, and it is not a conversation event.
const SESSION_START: &str = r#"{"type":"session.start","data":{"sessionId":"s1","version":1,"producer":"copilot-agent","copilotVersion":"1.0.88","startTime":"2026-10-18T18:49:33.347Z","context":{"cwd":"/Users/me/Desktop/vox","gitRoot":"/Users/me/Desktop/vox","repository":"me/vox","hostType":"github","branch":"main"}},"id":"e1","timestamp":"2026-10-18T18:49:33.350Z"}"#;

#[test]
fn the_project_comes_from_the_session_start_row() {
    let mut temp = NamedTempFile::new().unwrap();
    let user = r#"{"type":"user.message","data":{"content":"Review the importer"},"id":"e2","timestamp":"2026-10-18T18:49:41.000Z"}"#;
    writeln!(temp, "{SESSION_START}").unwrap();
    writeln!(temp, "{user}").unwrap();

    let (traj, _) = parse_copilot_file(temp.path(), "s1", 0).unwrap();
    assert_eq!(traj.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(traj.workspace_paths, vec!["/Users/me/Desktop/vox"]);
    assert_eq!(
        traj.events.len(),
        1,
        "session.start is not a conversation event"
    );
}

#[test]
fn a_git_root_outside_the_working_folder_is_kept_as_a_second_path() {
    let mut temp = NamedTempFile::new().unwrap();
    let start = SESSION_START.replace(
        r#""cwd":"/Users/me/Desktop/vox""#,
        r#""cwd":"/Users/me/Desktop/vox/apps""#,
    );
    writeln!(temp, "{start}").unwrap();
    let (traj, _) = parse_copilot_file(temp.path(), "s1", 0).unwrap();
    assert_eq!(
        traj.workspace_paths,
        vec!["/Users/me/Desktop/vox/apps", "/Users/me/Desktop/vox"]
    );
}

#[test]
fn a_session_with_no_start_row_has_no_project_hint() {
    let mut temp = NamedTempFile::new().unwrap();
    let user = r#"{"type":"user.message","data":{"content":"hello"},"id":"e2","timestamp":"2026-10-18T18:49:41.000Z"}"#;
    writeln!(temp, "{user}").unwrap();
    let (traj, _) = parse_copilot_file(temp.path(), "s1", 0).unwrap();
    assert_eq!(traj.project_hint, None);
}

/// What Copilot really writes around a conversation: the system prompt, internal calls to
/// small models (a session-title writer and a frustration classifier) and turn markers.
/// None of that was said by the user or the assistant.
const CONVERSATION: &[&str] = &[
    r#"{"type":"user.message","data":{"content":"hi","transformedContent":"<current_datetime>x</current_datetime>\n\nhi","messageId":"m1"},"id":"e1","timestamp":"2026-09-05T10:39:36.000Z"}"#,
    r#"{"type":"system.message","data":{"role":"system","content":"You are the GitHub Copilot CLI, a terminal assistant built by GitHub.","interactionId":"i1"},"id":"e2","timestamp":"2026-09-05T10:39:36.100Z"}"#,
    r#"{"type":"assistant.turn_start","data":{"turnId":"0","interactionId":"i1"},"id":"e3","timestamp":"2026-09-05T10:39:36.200Z"}"#,
    r#"{"type":"model.message","data":{"kind":"turn","callId":"c1","message":{"content":"<session-title>Session Initialization</session-title>","role":"assistant"}},"id":"e4","timestamp":"2026-09-05T10:39:36.300Z"}"#,
    r#"{"type":"model.message","data":{"kind":"turn","callId":"c2","message":{"content":"{\"frustration\":false,\"confidence\":\"high\"}","role":"assistant"}},"id":"e5","timestamp":"2026-09-05T10:39:36.400Z"}"#,
    r#"{"type":"assistant.message","data":{"messageId":"m2","content":"Hello! How can I help?","toolRequests":[],"phase":"final_answer"},"id":"e6","timestamp":"2026-09-05T10:39:37.000Z"}"#,
];

#[test]
fn only_what_the_user_and_the_assistant_said_is_conversation() {
    let mut temp = NamedTempFile::new().unwrap();
    for line in CONVERSATION {
        writeln!(temp, "{line}").unwrap();
    }
    let (traj, _) = parse_copilot_file(temp.path(), "s1", 0).unwrap();
    let said: Vec<_> = traj
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        said,
        vec![
            ("user", Some("hi")),
            ("assistant", Some("Hello! How can I help?"))
        ]
    );
}
