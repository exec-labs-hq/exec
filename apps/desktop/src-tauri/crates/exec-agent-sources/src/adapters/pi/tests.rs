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

/// Typed rows that are neither the session header nor a message, copied in shape from real
/// Pi and Prime Agent files: Prime's memory digest, a commit hook's findings, a retry notice,
/// a model change and a compaction. An extension injected them; nobody said them.
#[test]
fn rows_an_extension_injected_are_not_part_of_the_conversation() {
    let rows = [
        r#"{"type":"session","version":3,"id":"01a1","timestamp":"2026-10-19T07:03:42.678Z","cwd":"/Users/test/project"}"#,
        r#"{"type":"model_change","provider":"openai","modelId":"gpt-5.1","id":"a1","parentId":null,"timestamp":"2026-10-19T07:03:42.720Z"}"#,
        r#"{"type":"custom_message","customType":"harness_digest","content":"[harness-digest]\n\nThe persistent memories produced across this session so far","display":false,"id":"a2","parentId":"a1","timestamp":"2026-10-19T07:03:42.800Z"}"#,
        r#"{"type":"message","id":"a3","parentId":"a2","timestamp":"2026-10-19T07:03:43.000Z","message":{"role":"user","content":[{"type":"text","text":"Hi, how are you?"}],"timestamp":1792393423000}}"#,
        r#"{"type":"custom_message","customType":"tern-code-findings","content":"Tern has found 2 items that need to be settled.","display":true,"id":"a4","parentId":"a3","timestamp":"2026-10-19T07:03:44.000Z"}"#,
        r#"{"type":"custom_message","customType":"provider_retry_outcome","content":"Error: Provider rejected the request (ApiError, 400)","display":true,"id":"a5","parentId":"a4","timestamp":"2026-10-19T07:03:45.000Z"}"#,
        r#"{"type":"compaction","id":"a6","parentId":"a5","timestamp":"2026-10-19T07:03:46.000Z","summary":"Goal: something","firstKeptEntryId":"a3","tokensBefore":1000}"#,
        r#"{"type":"message","id":"a7","parentId":"a6","timestamp":"2026-10-19T07:03:47.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Doing well."}],"timestamp":1792393427000}}"#,
    ];
    let mut temp = NamedTempFile::new().unwrap();
    for row in rows {
        writeln!(temp, "{row}").unwrap();
    }
    let (traj, _) = parse_pi_file(temp.path(), "01a1", 0).unwrap();
    let said: Vec<_> = traj
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        said,
        [
            ("user", Some("Hi, how are you?")),
            ("assistant", Some("Doing well."))
        ]
    );
}
