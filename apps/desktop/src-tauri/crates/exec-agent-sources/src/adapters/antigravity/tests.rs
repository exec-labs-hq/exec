use std::io::Write;
use tempfile::NamedTempFile;

use super::identity::make_logical_key;
use super::parse::parse_transcript_file;

#[test]
fn test_logical_key_structure() {
    let key = make_logical_key("conv-123", 4, "USER_EXPLICIT", "USER_INPUT");
    assert_eq!(key, "conv-123:4:USER_EXPLICIT:USER_INPUT");
}

#[test]
fn test_parse_transcript_with_incomplete_line() {
    let mut temp = NamedTempFile::new().unwrap();
    let line1 = r#"{"step_index":0,"source":"USER","type":"USER_INPUT","content":"Fix the bug","created_at":"2026-09-27T10:00:00Z"}"#;
    let line2 = r#"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","content":"Done","created_at":"2026-09-27T10:01:00Z"}"#;
    let incomplete = r#"{"step_index":2,"source":"MODEL","type":"PLAN"#; // incomplete line without \n

    writeln!(temp, "{line1}").unwrap();
    writeln!(temp, "{line2}").unwrap();
    write!(temp, "{incomplete}").unwrap(); // no newline

    let (traj, offset) = parse_transcript_file(temp.path(), "conv-abc", 0).unwrap();
    assert_eq!(traj.events.len(), 2);
    assert_eq!(
        traj.events[0].visible_content.as_deref(),
        Some("Fix the bug")
    );
    assert_eq!(traj.events[1].visible_content.as_deref(), Some("Done"));

    // Offset should stop before the incomplete line
    let expected_len = (line1.len() + 1 + line2.len() + 1) as u64;
    assert_eq!(offset, expected_len);
}

#[test]
fn test_parse_planner_tool_call_and_following_generic_result() {
    let mut temp = NamedTempFile::new().unwrap();
    let user = r#"{"step_index":0,"source":"USER","type":"USER_INPUT","content":"Inspect it","created_at":"2026-09-28T10:00:00Z"}"#;
    let tool = r#"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","tool_calls":[{"name":"read_file","args":{"path":"/workspace/a.rs"}}],"created_at":"2026-09-28T10:00:01Z"}"#;
    let result = r#"{"step_index":2,"source":"MODEL","type":"GENERIC","content":"file contents","status":"DONE","created_at":"2026-09-28T10:00:02Z"}"#;
    let assistant = r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","content":"Inspection complete","created_at":"2026-09-28T10:00:03Z"}"#;
    writeln!(temp, "{user}").unwrap();
    writeln!(temp, "{tool}").unwrap();
    writeln!(temp, "{result}").unwrap();
    writeln!(temp, "{assistant}").unwrap();

    let (trajectory, _) = parse_transcript_file(temp.path(), "conv-tools", 0).unwrap();

    assert_eq!(trajectory.events[1].event_kind, "tool_use");
    assert_eq!(trajectory.events[1].tool_name.as_deref(), Some("read_file"));
    assert!(trajectory.events[1]
        .visible_content
        .as_deref()
        .is_some_and(|content| content.contains("read_file")));
    assert_eq!(trajectory.events[2].event_kind, "tool_result");
    assert_eq!(trajectory.events[2].tool_name.as_deref(), Some("read_file"));
    assert_eq!(
        trajectory.events[2].result_summary.as_deref(),
        Some("file contents")
    );
    assert_eq!(trajectory.events[3].event_kind, "assistant");
}

#[test]
fn test_discover_and_scan_real_antigravity_brain_layout() {
    use super::AntigravityAdapter;
    use crate::contracts::SourceAdapter;
    use std::fs;
    use std::sync::atomic::AtomicBool;
    use tempfile::tempdir;

    let tmp = tempdir().unwrap();
    let home = std::fs::canonicalize(tmp.path()).unwrap();
    let conv_id = "01a071f4-05a7-70b3-959e-a70a656ebc8c";
    let transcript_dir = home
        .join(".gemini")
        .join("antigravity-cli")
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs");
    fs::create_dir_all(&transcript_dir).unwrap();
    let transcript_file = transcript_dir.join("transcript.jsonl");

    let line = r#"{"step_index":0,"source":"USER","type":"USER_INPUT","content":"Hello Antigravity","created_at":"2026-09-28T10:00:00Z"}"#;
    fs::write(&transcript_file, format!("{line}\n")).unwrap();

    let adapter = AntigravityAdapter;
    let detected = adapter.detect(&home);
    assert!(detected.is_some(), "detect() must find primary root");
    let brain_dir = detected.unwrap();

    // Must discover when given user home
    let from_home = super::discover::discover_transcripts(&home);
    assert_eq!(from_home.len(), 1);
    assert_eq!(from_home[0], transcript_file);

    // Must discover when given resolved brain directory
    let from_brain = super::discover::discover_transcripts(&brain_dir);
    assert_eq!(from_brain.len(), 1);
    assert_eq!(from_brain[0], transcript_file);

    // Scan streaming with resolved brain_dir
    let cancelled = AtomicBool::new(false);
    let mut collected = Vec::new();
    let cursor = adapter
        .scan_streaming(&brain_dir, None, &cancelled, &mut |traj| {
            collected.push(traj);
            Ok(())
        })
        .unwrap();

    assert_eq!(collected.len(), 1);
    assert_eq!(collected[0].native_session_id, conv_id);
    assert_eq!(collected[0].events.len(), 1);
    assert_eq!(
        collected[0].events[0].visible_content.as_deref(),
        Some("Hello Antigravity")
    );
    assert!(cursor.is_some(), "Cursor must be produced");
}

/// `<root>/brain/<conversation>/.system_generated/logs/transcript.jsonl`, with the
/// `conversation_summaries.db` Antigravity keeps beside `brain/`.
mod workspace_from_summaries {
    use rusqlite::Connection;
    use std::fs;
    use std::path::{Path, PathBuf};
    use tempfile::tempdir;

    use super::super::parse::parse_transcript_file;

    const CONVERSATION: &str = "01a071f4";
    const TOOL_CALL: &str = r#"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","content":"Reading.","created_at":"2026-09-27T10:01:00Z","tool_calls":[{"name":"view_file","args":{"AbsolutePath":"/elsewhere/notes/todo.md"}}]}"#;
    const PROMPT: &str = r#"{"step_index":0,"source":"USER","type":"USER_INPUT","content":"Fix the bug","created_at":"2026-09-27T10:00:00Z"}"#;

    fn transcript(root: &Path, lines: &[&str]) -> PathBuf {
        let dir = root
            .join("brain")
            .join(CONVERSATION)
            .join(".system_generated")
            .join("logs");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("transcript.jsonl");
        fs::write(&file, lines.join("\n") + "\n").unwrap();
        file
    }

    fn summaries(root: &Path, workspace_uris: &str) {
        let conn = Connection::open(root.join("conversation_summaries.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', workspace_uris text NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO conversation_summaries (conversation_id, workspace_uris) VALUES (?1, ?2)",
            rusqlite::params![CONVERSATION, workspace_uris],
        )
        .unwrap();
    }

    #[test]
    fn the_workspace_the_app_recorded_beats_a_guess_from_tool_paths() {
        let dir = tempdir().unwrap();
        summaries(dir.path(), r#"["file:///Users/me/Desktop/vox"]"#);
        let file = transcript(dir.path(), &[PROMPT, TOOL_CALL]);
        let (t, _) = parse_transcript_file(&file, CONVERSATION, 0).unwrap();
        assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
        assert_eq!(
            t.workspace_paths,
            vec!["/Users/me/Desktop/vox", "/elsewhere/notes"]
        );
    }

    #[test]
    fn a_recorded_workspace_is_decoded_from_its_file_uri() {
        let dir = tempdir().unwrap();
        summaries(
            dir.path(),
            r#"["file:///Users/me/Repo%27s/App","https://example.com/not-a-folder"]"#,
        );
        let file = transcript(dir.path(), &[PROMPT]);
        let (t, _) = parse_transcript_file(&file, CONVERSATION, 0).unwrap();
        assert_eq!(
            t.workspace_paths,
            vec!["/Users/me/Repo's/App"],
            "only file URIs are folders"
        );
    }

    #[test]
    fn with_no_summary_the_tool_paths_are_still_the_fallback() {
        let dir = tempdir().unwrap();
        let file = transcript(dir.path(), &[PROMPT, TOOL_CALL]);
        let (t, _) = parse_transcript_file(&file, CONVERSATION, 0).unwrap();
        assert_eq!(t.project_hint.as_deref(), Some("/elsewhere/notes"));
    }

    #[test]
    fn a_conversation_missing_from_the_summaries_falls_back_the_same_way() {
        let dir = tempdir().unwrap();
        summaries(dir.path(), "[]");
        let conn = Connection::open(dir.path().join("conversation_summaries.db")).unwrap();
        conn.execute(
            "UPDATE conversation_summaries SET conversation_id = 'other'",
            [],
        )
        .unwrap();
        let file = transcript(dir.path(), &[PROMPT, TOOL_CALL]);
        let (t, _) = parse_transcript_file(&file, CONVERSATION, 0).unwrap();
        assert_eq!(t.project_hint.as_deref(), Some("/elsewhere/notes"));
    }
}
