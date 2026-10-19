use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

use super::discover::discover_session_files;
use super::parse::parse_grok_file;

/// Rows of a Grok Build `chat_history.jsonl` in the shape it writes, shortened. Grok injects
/// a system prompt, workspace info and skill lists as rows of its own; the person's prompts
/// are the `user` rows that carry a `prompt_index`, wrapped in `<user_query>`.
const CHAT: &[&str] = &[
    r#"{"type":"system","content":"You are Grok 4.7 released by xAI."}"#,
    r#"{"type":"user","content":[{"type":"text","text":"<user_info>\nOS Version: macos\nWorkspace Path: /Users/me/Desktop/vox\n</user_info>"}]}"#,
    r#"{"type":"user","content":[{"type":"text","text":"<system-reminder>\nThe following skills are available.\n</system-reminder>"}],"synthetic_reason":"skills"}"#,
    r#"{"type":"user","content":[{"type":"text","text":"<user_query>\nWhy is the build red?\n</user_query>"}],"prompt_index":0}"#,
    r#"{"type":"reasoning","id":"rs_1","summary":[{"type":"summary_text","text":"The user asks about the build."}],"encrypted_content":"abc","status":null}"#,
    r#"{"type":"assistant","content":"Let me check the logs.","model_id":"grok-4.7","reasoning_effort":"high"}"#,
];

/// A turn that used a tool, in the shape Grok wrote it for a real run. The call is a field of
/// the `assistant` row with its arguments as a JSON string, and its result is a row of its own.
const TOOL_TURN: &[&str] = &[
    r#"{"type":"user","content":[{"type":"text","text":"<user_query>\nRead README.md and tell me its first line.\n</user_query>"}],"prompt_index":0}"#,
    r#"{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"abc","status":"completed"}"#,
    r#"{"type":"assistant","content":"I'll read `README.md`.","tool_calls":[{"id":"call-1","name":"read_file","arguments":"{\"target_file\":\"/a/README.md\",\"limit\":5}"}],"model_id":"grok-4.7"}"#,
    r#"{"type":"tool_result","tool_call_id":"call-1","content":"1\u2192# probe\n"}"#,
    r#"{"type":"assistant","content":"The first line is `# probe`.","model_id":"grok-4.7"}"#,
];

const SUMMARY: &str = r#"{"info":{"id":"01a0","cwd":"/Users/me/Desktop/vox"},"session_summary":"Why is the build red?","created_at":"2026-10-02T11:39:48.018540Z","updated_at":"2026-10-02T11:39:57.399756Z","generated_title":"Build failure","git_root_dir":"/Users/me/Desktop/vox/"}"#;

/// `<sessions>/<url-encoded folder>/<session>/{chat_history.jsonl, summary.json}`
fn write_session(sessions: &Path, summary: Option<&str>, lines: &[&str]) -> PathBuf {
    let dir = sessions.join("%2FUsers%2Fme%2FDesktop%2Fvox").join("01a0");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("chat_history.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    if let Some(summary) = summary {
        fs::write(dir.join("summary.json"), summary).unwrap();
    }
    file
}

#[test]
fn reads_the_prompts_and_replies_and_skips_what_grok_injects() {
    let dir = tempdir().unwrap();
    let file = write_session(dir.path(), Some(SUMMARY), CHAT);
    let (t, offset) = parse_grok_file(&file, "01a0", 0).unwrap();
    let summary: Vec<_> = t
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("user", Some("Why is the build red?")),
            ("assistant", Some("Let me check the logs."))
        ]
    );
    assert_eq!(t.events[0].logical_key, "01a0:p0");
    assert!(offset > 0);
}

#[test]
fn the_summary_names_the_project_the_title_and_when_it_happened() {
    let dir = tempdir().unwrap();
    let file = write_session(dir.path(), Some(SUMMARY), CHAT);
    let (t, _) = parse_grok_file(&file, "01a0", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.title, "Build failure");
    assert_eq!(
        t.started_at, 1_790_941_188_018,
        "chat rows carry no time, so events take the session's creation time"
    );
}

#[test]
fn without_a_summary_the_folder_comes_from_the_encoded_directory_name() {
    let dir = tempdir().unwrap();
    let file = write_session(dir.path(), None, CHAT);
    let (t, _) = parse_grok_file(&file, "01a0", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.title, "Why is the build red?");
}

#[test]
fn resuming_reads_only_the_new_rows() {
    let dir = tempdir().unwrap();
    let file = write_session(dir.path(), Some(SUMMARY), &CHAT[..4]);
    let (first, offset) = parse_grok_file(&file, "01a0", 0).unwrap();
    assert_eq!(first.events.len(), 1);
    let mut f = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for line in &CHAT[4..] {
        writeln!(f, "{line}").unwrap();
    }
    let (rest, _) = parse_grok_file(&file, "01a0", offset).unwrap();
    assert_eq!(rest.events.len(), 1);
    assert_eq!(rest.events[0].event_kind, "assistant");
}

#[test]
fn discovery_finds_each_sessions_chat_history_under_its_folder() {
    let dir = tempdir().unwrap();
    let sessions = dir.path().canonicalize().unwrap();
    let file = write_session(&sessions, Some(SUMMARY), CHAT);
    let folder = sessions.join("%2FUsers%2Fme%2FDesktop%2Fvox");
    fs::write(folder.join("prompt_history.jsonl"), "{}\n").unwrap();
    fs::write(folder.join("01a0").join("events.jsonl"), "{}\n").unwrap();
    assert_eq!(discover_session_files(&sessions), vec![file]);
}

#[test]
fn a_tool_call_and_its_result_are_recorded_between_the_replies() {
    let dir = tempdir().unwrap();
    let file = write_session(dir.path(), Some(SUMMARY), TOOL_TURN);
    let (t, _) = parse_grok_file(&file, "01a0", 0).unwrap();
    let kinds: Vec<_> = t.events.iter().map(|e| e.event_kind.as_str()).collect();
    assert_eq!(
        kinds,
        ["user", "assistant", "tool_use", "tool_result", "assistant"]
    );
    let call = &t.events[2];
    assert_eq!(call.tool_name.as_deref(), Some("read_file"));
    assert_eq!(call.visible_content.as_deref(), Some("/a/README.md"));
    let result = &t.events[3];
    assert_eq!(result.outcome.as_deref(), Some("ok"));
    assert!(result
        .result_summary
        .as_deref()
        .unwrap()
        .contains("# probe"));
    let keys: std::collections::HashSet<_> = t.events.iter().map(|e| &e.logical_key).collect();
    assert_eq!(keys.len(), t.events.len(), "every event has its own key");
}

#[test]
fn a_tool_call_with_unreadable_arguments_is_still_recorded_by_name() {
    let dir = tempdir().unwrap();
    let broken = r#"{"type":"assistant","content":"","tool_calls":[{"id":"call-9","name":"grep","arguments":"{not json"}]}"#;
    let file = write_session(dir.path(), Some(SUMMARY), &[TOOL_TURN[0], broken]);
    let (t, _) = parse_grok_file(&file, "01a0", 0).unwrap();
    let call = t
        .events
        .iter()
        .find(|e| e.event_kind == "tool_use")
        .unwrap();
    assert_eq!(call.tool_name.as_deref(), Some("grep"));
    assert_eq!(call.visible_content, None);
}
