use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::discover::{detect_primary_root, discover_session_files};
use super::parse::parse_qwen_file;

/// A Qwen Code session in the shape it writes (v0.24), shortened: one record per turn,
/// Gemini-style `message.parts`, a `provenance` saying where the record came from, and
/// telemetry rows of type `system` between them.
const SESSION: &[&str] = &[
    r#"{"uuid":"r1","parentUuid":null,"sessionId":"s1","timestamp":"2026-10-18T18:58:19.895Z","type":"user","provenance":"real_user","cwd":"/Users/me/Desktop/vox","version":"0.24.5","gitBranch":"main","message":{"role":"user","parts":[{"text":"Read the README file and tell me what it says."}]}}"#,
    r#"{"uuid":"r2","parentUuid":"r1","sessionId":"s1","timestamp":"2026-10-18T18:58:19.900Z","type":"system","provenance":"system","cwd":"/Users/me/Desktop/vox","subtype":"ui_telemetry","systemPayload":{"uiEvent":{}}}"#,
    r#"{"uuid":"r3","parentUuid":"r2","sessionId":"s1","timestamp":"2026-10-18T18:58:19.994Z","type":"assistant","provenance":"assistant_output","cwd":"/Users/me/Desktop/vox","model":"qwen3-coder","message":{"role":"model","parts":[{"text":"Let me read the README first."},{"functionCall":{"id":"call_1","name":"read_file","args":{"file_path":"/Users/me/Desktop/vox/README.md"}}}]}}"#,
    r#"{"uuid":"r4","parentUuid":"r3","sessionId":"s1","timestamp":"2026-10-18T18:58:20.016Z","type":"tool_result","provenance":"tool_result","cwd":"/Users/me/Desktop/vox","message":{"role":"user","parts":[{"functionResponse":{"id":"call_1","name":"read_file","response":{"output":"readme text\n"}}}]},"toolCallResult":{"callId":"call_1","status":"success","resultDisplay":""}}"#,
    r#"{"uuid":"r5","parentUuid":"r4","sessionId":"s1","timestamp":"2026-10-18T18:58:20.033Z","type":"assistant","provenance":"assistant_output","cwd":"/Users/me/Desktop/vox","message":{"role":"model","parts":[{"thought":true,"text":"hidden reasoning"},{"text":"It says vox."}]}}"#,
];

fn write(lines: &[&str]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempdir().unwrap();
    let file = dir.path().join("s1.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    (dir, file)
}

#[test]
fn reads_the_conversation_from_a_real_shaped_session() {
    let (_dir, file) = write(SESSION);
    let (t, offset) = parse_qwen_file(&file, "s1", 0).unwrap();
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
            ("tool_result", Some("readme text\n")),
            ("assistant", Some("It says vox.")),
        ],
        "telemetry rows and hidden reasoning are not conversation"
    );
    assert_eq!(t.events[2].tool_name.as_deref(), Some("read_file"));
    assert_eq!(t.events[3].outcome.as_deref(), Some("ok"));
    let keys: Vec<_> = t.events.iter().map(|e| e.logical_key.as_str()).collect();
    assert_eq!(keys, vec!["s1:r1", "s1:r3", "s1:r3#1", "s1:r4", "s1:r5"]);
    assert_eq!(t.title, "Read the README file and tell me what it says.");
    assert!(offset > 0);
}

#[test]
fn the_project_is_the_folder_named_by_the_records() {
    let (_dir, file) = write(SESSION);
    let (t, _) = parse_qwen_file(&file, "s1", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.workspace_paths, vec!["/Users/me/Desktop/vox"]);
}

#[test]
fn a_failed_tool_call_is_recorded_as_an_error() {
    let (_dir, file) = write(&[
        r#"{"uuid":"r4","sessionId":"s1","timestamp":"2026-10-18T18:58:20.016Z","type":"tool_result","message":{"role":"user","parts":[{"functionResponse":{"id":"c","name":"read_file","response":{"error":"File not found"}}}]},"toolCallResult":{"callId":"c","status":"error","error":{"message":"File not found"}}}"#,
    ]);
    let (t, _) = parse_qwen_file(&file, "s1", 0).unwrap();
    assert_eq!(t.events[0].outcome.as_deref(), Some("error"));
    assert_eq!(
        t.events[0].result_summary.as_deref(),
        Some("File not found")
    );
}

#[test]
fn only_what_the_person_typed_is_a_user_message() {
    let (_dir, file) = write(&[
        r#"{"uuid":"a","sessionId":"s1","timestamp":"2026-10-18T18:58:19.000Z","type":"user","provenance":"hook_context","message":{"role":"user","parts":[{"text":"injected by a hook"}]}}"#,
        r#"{"uuid":"b","sessionId":"s1","timestamp":"2026-10-18T18:58:20.000Z","type":"user","provenance":"real_user","message":{"role":"user","parts":[{"text":"hello"}]}}"#,
    ]);
    let (t, _) = parse_qwen_file(&file, "s1", 0).unwrap();
    assert_eq!(t.events.len(), 1);
    assert_eq!(t.events[0].visible_content.as_deref(), Some("hello"));
}

#[test]
fn discovery_reads_each_projects_chats_and_skips_runtime_and_ledger_files() {
    let dir = tempdir().unwrap();
    let projects = dir
        .path()
        .canonicalize()
        .unwrap()
        .join(".qwen")
        .join("projects");
    let chats = projects.join("-Users-me-Desktop-vox").join("chats");
    fs::create_dir_all(&chats).unwrap();
    for name in ["s1.jsonl", "s1.runtime.json", "s1.ledger.jsonl", "s2.jsonl"] {
        fs::write(chats.join(name), "{}\n").unwrap();
    }
    assert_eq!(
        detect_primary_root(projects.parent().unwrap().parent().unwrap()),
        Some(projects.clone())
    );
    let names: Vec<_> = discover_session_files(&projects)
        .iter()
        .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["s1.jsonl", "s2.jsonl"]);
}
