use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::discover::discover_session_files;
use super::parse::parse_kimi_file;

/// Rows of a Kimi Code `wire.jsonl` in the shape it writes (protocol 1.5), shortened.
/// The journal records everything that happens; the conversation is the user's prompts
/// (`turn.prompt`) plus the text, tool calls and tool results of each loop step.
const WIRE: &[&str] = &[
    r#"{"type":"metadata","protocol_version":"1.5","created_at":1792349859594}"#,
    r#"{"type":"profile.bind","agentId":"main","modelAlias":"mock","profileName":"agent","systemPrompt":"You are Kimi Code CLI."}"#,
    r#"{"type":"turn.prompt","agentId":"main","input":[{"type":"text","text":"Read the README file and tell me what it says."}],"origin":{"kind":"user"},"promptId":"msg_01","time":1792349887012}"#,
    r#"{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"Read the README file and tell me what it says."}],"toolCalls":[],"origin":{"kind":"user"},"id":"msg_01"},"time":1792349887013}"#,
    r#"{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>\nToday's date is 2026-10-19.\n</system-reminder>"}],"toolCalls":[],"origin":{"kind":"injection","variant":"date_change"}},"time":1792349887014}"#,
    r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.begin","uuid":"s1","turnId":"0","step":1},"time":1792349887020}"#,
    r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p1","turnId":"0","step":1,"part":{"type":"text","text":"Let me read the README first."}},"time":1792349887036}"#,
    r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"tool.call","uuid":"c1","turnId":"0","step":1,"toolCallId":"call_1","name":"Read","args":{"path":"/Users/me/Desktop/vox/README.md"},"display":{"kind":"file_io"}},"time":1792349887049}"#,
    r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"tool.result","parentUuid":"c1","toolCallId":"call_1","result":{"output":"1\tvox","note":"<system>1 line read</system>"}},"time":1792349887054}"#,
    r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p2","turnId":"0","step":2,"part":{"type":"text","text":"It says vox."}},"time":1792349887065}"#,
    r#"{"type":"turn.ended","agentId":"main","turnId":0,"reason":"completed","durationMs":24,"time":1792349887070}"#,
];

/// `<root>/sessions/<workspace>/<session>/{state.json, agents/main/wire.jsonl}`.
fn session_dir(root: &std::path::Path) -> std::path::PathBuf {
    let dir = root
        .join("sessions")
        .join("wd_vox_1234")
        .join("session_abc");
    fs::create_dir_all(dir.join("agents").join("main")).unwrap();
    dir
}

fn write_wire(dir: &std::path::Path, lines: &[&str]) -> std::path::PathBuf {
    let file = dir.join("agents").join("main").join("wire.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    file
}

#[test]
fn reads_the_conversation_from_a_real_shaped_journal() {
    let root = tempdir().unwrap();
    let dir = session_dir(root.path());
    let file = write_wire(&dir, WIRE);
    let (t, offset) = parse_kimi_file(&file, "session_abc", 0).unwrap();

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
            (
                "user",
                Some("Read the README file and tell me what it says.")
            ),
            ("assistant", Some("Let me read the README first.")),
            ("tool_use", Some("/Users/me/Desktop/vox/README.md")),
            ("tool_result", Some("1\tvox")),
            ("assistant", Some("It says vox.")),
        ],
        "the prompt is read once, and injected reminders and bookkeeping are not conversation"
    );
    assert_eq!(t.events[2].tool_name.as_deref(), Some("Read"));
    assert_eq!(t.events[3].outcome.as_deref(), Some("ok"));
    assert_eq!(t.events[0].occurred_at, 1_792_349_887_012);
    assert_eq!(t.title, "Read the README file and tell me what it says.");
    assert!(offset > 0);
}

#[test]
fn the_project_is_the_folder_named_by_the_sessions_state() {
    let root = tempdir().unwrap();
    let dir = session_dir(root.path());
    fs::write(
        dir.join("state.json"),
        r#"{"id":"session_abc","version":2,"cwd":"/Users/me/Desktop/vox","createdAt":1792349859574}"#,
    )
    .unwrap();
    let file = write_wire(&dir, WIRE);
    let (t, _) = parse_kimi_file(&file, "session_abc", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.workspace_paths, vec!["/Users/me/Desktop/vox"]);
}

#[test]
fn a_session_without_readable_state_has_no_project_hint() {
    let root = tempdir().unwrap();
    let dir = session_dir(root.path());
    let file = write_wire(&dir, WIRE);
    let (t, _) = parse_kimi_file(&file, "session_abc", 0).unwrap();
    assert_eq!(t.project_hint, None);
}

#[test]
fn a_failed_tool_is_recorded_as_an_error() {
    let root = tempdir().unwrap();
    let dir = session_dir(root.path());
    let file = write_wire(
        &dir,
        &[
            r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"tool.result","toolCallId":"call_1","result":{"error":"No such file"}},"time":1792349887054}"#,
        ],
    );
    let (t, _) = parse_kimi_file(&file, "session_abc", 0).unwrap();
    assert_eq!(t.events[0].outcome.as_deref(), Some("error"));
    assert_eq!(t.events[0].result_summary.as_deref(), Some("No such file"));
}

#[test]
fn resuming_reads_only_the_new_rows() {
    let root = tempdir().unwrap();
    let dir = session_dir(root.path());
    let file = write_wire(&dir, &WIRE[..7]);
    let (_, offset) = parse_kimi_file(&file, "session_abc", 0).unwrap();
    let mut f = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for line in &WIRE[7..] {
        writeln!(f, "{line}").unwrap();
    }
    let (rest, _) = parse_kimi_file(&file, "session_abc", offset).unwrap();
    let kinds: Vec<_> = rest.events.iter().map(|e| e.event_kind.as_str()).collect();
    assert_eq!(kinds, vec!["tool_use", "tool_result", "assistant"]);
}

#[test]
fn discovery_finds_each_sessions_main_journal_only() {
    let root = tempdir().unwrap();
    let root = root.path().canonicalize().unwrap();
    let dir = session_dir(&root);
    write_wire(&dir, WIRE);
    fs::create_dir_all(dir.join("agents").join("sub1")).unwrap();
    fs::write(dir.join("agents").join("sub1").join("wire.jsonl"), "{}\n").unwrap();
    fs::write(root.join("session_index.jsonl"), "{}\n").unwrap();
    let found = discover_session_files(&root.join("sessions"));
    assert_eq!(
        found,
        vec![dir.join("agents").join("main").join("wire.jsonl")]
    );
}
