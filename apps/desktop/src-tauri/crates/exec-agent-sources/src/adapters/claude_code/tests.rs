use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::parse::parse_claude_file;

/// Records in the shape Claude Code writes today, shortened. Bookkeeping rows come first,
/// as in a real file, and the conversation rows carry ISO timestamps and nested messages.
const SESSION: &[&str] = &[
    r#"{"type":"last-prompt","leafUuid":"u9","sessionId":"s1"}"#,
    r#"{"type":"permission-mode","permissionMode":"auto","sessionId":"s1"}"#,
    r#"{"parentUuid":null,"isSidechain":false,"attachment":{"type":"hook_success","hookName":"SessionStart:startup"},"type":"attachment","uuid":"a1","timestamp":"2026-10-13T18:22:57.000Z","cwd":"/Users/me/Desktop/vox","sessionId":"s1"}"#,
    r#"{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"Why does the build fail?"},"uuid":"u1","timestamp":"2026-10-13T18:22:58.393Z","cwd":"/Users/me/Desktop/vox","sessionId":"s1"}"#,
    r#"{"parentUuid":"u1","isSidechain":false,"type":"assistant","message":{"id":"m1","type":"message","role":"assistant","content":[{"type":"thinking","thinking":"hidden"}]},"uuid":"a2","timestamp":"2026-10-13T18:22:59.000Z","cwd":"/Users/me/Desktop/vox","sessionId":"s1"}"#,
    r#"{"parentUuid":"a2","isSidechain":false,"type":"assistant","message":{"id":"m1","type":"message","role":"assistant","content":[{"type":"text","text":"Let me look."},{"type":"tool_use","id":"call_1","name":"Read","input":{"file_path":"/Users/me/Desktop/vox/Makefile"}}]},"uuid":"a3","timestamp":"2026-10-13T18:23:00.000Z","cwd":"/Users/me/Desktop/vox/apps","sessionId":"s1"}"#,
    r#"{"parentUuid":"a3","isSidechain":false,"type":"user","message":{"role":"user","content":[{"tool_use_id":"call_1","type":"tool_result","content":"1\tall:\n2\tbuild","is_error":false}]},"uuid":"u2","timestamp":"2026-10-13T18:23:01.000Z","cwd":"/Users/me/Desktop/vox","sessionId":"s1"}"#,
    r#"{"type":"system","subtype":"turn_duration","durationMs":3777,"uuid":"y1","timestamp":"2026-10-13T18:23:02.148Z","cwd":"/Users/me/Desktop/vox","sessionId":"s1"}"#,
    r#"{"type":"ai-title","aiTitle":"Fix the failing build","sessionId":"s1"}"#,
];

fn write(lines: &[&str]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempdir().unwrap();
    // Claude Code names the project folder after its path with "/" turned into "-".
    let project = dir.path().join("-Users-me-Desktop-vox");
    fs::create_dir_all(&project).unwrap();
    let file = project.join("s1.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    (dir, file)
}

#[test]
fn reads_the_conversation_from_a_real_shaped_session() {
    let (_dir, file) = write(SESSION);
    let (t, offset) = parse_claude_file(&file, "s1", 0).unwrap();

    let summary: Vec<_> = t
        .events
        .iter()
        .map(|e| {
            (
                e.event_kind.as_str(),
                e.visible_content.as_deref().or(e.result_summary.as_deref()),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("user", Some("Why does the build fail?")),
            ("assistant", Some("Let me look.")),
            ("tool_use", Some("/Users/me/Desktop/vox/Makefile")),
            ("tool_result", Some("1\tall:\n2\tbuild")),
        ],
        "bookkeeping rows, hidden reasoning and system rows are not conversation"
    );
    assert_eq!(t.events[2].tool_name.as_deref(), Some("Read"));
    assert_eq!(t.events[3].outcome.as_deref(), Some("ok"));
    assert_eq!(t.title, "Fix the failing build");
    assert_eq!(t.started_at, 1_791_915_778_393);
    assert!(offset > 0);
}

#[test]
fn the_project_is_the_folder_the_session_started_in() {
    let (_dir, file) = write(SESSION);
    let (t, _) = parse_claude_file(&file, "s1", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(
        t.workspace_paths,
        vec!["/Users/me/Desktop/vox"],
        "a later cd does not add a second folder"
    );
}

#[test]
fn one_record_with_several_blocks_gets_distinct_stable_keys() {
    let (_dir, file) = write(SESSION);
    let (t, _) = parse_claude_file(&file, "s1", 0).unwrap();
    let keys: Vec<_> = t.events.iter().map(|e| e.logical_key.as_str()).collect();
    assert_eq!(keys, vec!["s1:u1", "s1:a3", "s1:a3#1", "s1:u2"]);
}

#[test]
fn resuming_reads_only_new_records_and_keeps_their_keys() {
    let (_dir, file) = write(&SESSION[..6]);
    let (first, offset) = parse_claude_file(&file, "s1", 0).unwrap();
    let mut f = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for line in &SESSION[6..] {
        writeln!(f, "{line}").unwrap();
    }
    let (rest, _) = parse_claude_file(&file, "s1", offset).unwrap();
    let (all, _) = parse_claude_file(&file, "s1", 0).unwrap();
    let mut joined: Vec<_> = first
        .events
        .iter()
        .chain(rest.events.iter())
        .map(|e| e.logical_key.clone())
        .collect();
    joined.dedup();
    assert_eq!(
        joined,
        all.events
            .iter()
            .map(|e| e.logical_key.clone())
            .collect::<Vec<_>>()
    );
    assert_eq!(rest.events.len(), 1);
}

#[test]
fn context_the_agent_injects_is_not_a_user_message() {
    let (_dir, file) = write(&[
        r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"Caveat: the messages below were generated by the user while running local commands."},"uuid":"m1","timestamp":"2026-10-13T18:22:58.000Z"}"#,
        r#"{"type":"user","isSidechain":true,"message":{"role":"user","content":"sub-agent prompt"},"uuid":"m2","timestamp":"2026-10-13T18:22:58.000Z"}"#,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>\ntoday is Monday\n</system-reminder>"}]},"uuid":"m3","timestamp":"2026-10-13T18:22:58.000Z"}"#,
        r#"{"type":"user","message":{"role":"user","content":"hello"},"uuid":"m4","timestamp":"2026-10-13T18:22:59.000Z"}"#,
    ]);
    let (t, _) = parse_claude_file(&file, "s1", 0).unwrap();
    assert_eq!(t.events.len(), 1);
    assert_eq!(t.events[0].visible_content.as_deref(), Some("hello"));
}

#[test]
fn a_session_that_never_names_its_folder_has_no_project_hint() {
    let (_dir, file) = write(&[r#"{"type":"last-prompt","sessionId":"s1"}"#]);
    let (t, _) = parse_claude_file(&file, "s1", 0).unwrap();
    assert_eq!(
        t.project_hint, None,
        "the encoded directory name is not a path"
    );
    assert!(t.workspace_paths.is_empty());
}

#[test]
fn an_oversized_record_is_skipped_without_losing_the_ones_after_it() {
    let huge = "x".repeat(crate::limits::MAX_JSONL_LINE_BYTES + 2048);
    let big =
        format!(r#"{{"type":"user","message":{{"role":"user","content":"{huge}"}},"uuid":"big"}}"#);
    let (_dir, file) = write(&[
        r#"{"type":"user","message":{"role":"user","content":"before"},"uuid":"u1"}"#,
        &big,
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"after"}]},"uuid":"u3"}"#,
    ]);
    let (t, offset) = parse_claude_file(&file, "s1", 0).unwrap();
    let texts: Vec<_> = t
        .events
        .iter()
        .filter_map(|e| e.visible_content.as_deref())
        .collect();
    assert_eq!(texts, vec!["before", "after"]);
    assert_eq!(offset, fs::metadata(&file).unwrap().len());
}
