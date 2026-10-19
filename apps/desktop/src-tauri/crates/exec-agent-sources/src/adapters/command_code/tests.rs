use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::discover::discover_session_files;
use super::parse::parse_command_code_file;

/// A Command Code session in the shape it writes today. It uses the same session format as
/// Pi: a `session` row naming the folder, then nested `message` rows.
const SESSION: &[&str] = &[
    r#"{"type":"session","version":3,"id":"486674d8","timestamp":"2026-09-05T10:49:41.677Z","cwd":"/Users/me/Desktop/vox"}"#,
    r#"{"type":"message","id":"23a7e19a","parentId":null,"timestamp":"2026-09-05T10:50:56.881Z","message":{"role":"user","content":[{"type":"text","text":"Fix the flaky retry test"}],"meta":{"source":"user","createdAt":1788605455218,"messageId":"25b6"}}}"#,
    r#"{"type":"message","id":"0a10b602","parentId":"23a7e19a","timestamp":"2026-09-05T10:50:56.882Z","message":{"role":"assistant","content":[{"type":"text","text":"Looking at it."}],"meta":{"messageId":"0405"}}}"#,
];

#[test]
fn reads_a_real_shaped_command_code_session_as_command_code() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("486674d8.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in SESSION {
        writeln!(f, "{line}").unwrap();
    }
    let (t, offset) = parse_command_code_file(&file, "486674d8", 0).unwrap();
    assert_eq!(t.harness_id, "command_code");
    let texts: Vec<_> = t
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        texts,
        vec![
            ("user", Some("Fix the flaky retry test")),
            ("assistant", Some("Looking at it."))
        ]
    );
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.title, "Fix the flaky retry test");
    assert!(offset > 0);
}

#[test]
fn discovery_finds_sessions_and_not_the_bookkeeping_files_beside_them() {
    let dir = tempdir().unwrap();
    // Discovery refuses symlinked roots, and macOS temp folders sit behind one.
    let root = dir.path().canonicalize().unwrap();
    let project = root.join("users-me-desktop-vox");
    fs::create_dir_all(&project).unwrap();
    for name in [
        "486674d8.jsonl",
        "486674d8.checkpoints.jsonl",
        "486674d8.meta.json",
        "4883caba.checkpoints.jsonl",
    ] {
        fs::write(project.join(name), "{}\n").unwrap();
    }
    let found = discover_session_files(&root);
    let names: Vec<_> = found
        .iter()
        .map(|p| p.file_name().unwrap().to_string_lossy().to_string())
        .collect();
    assert_eq!(names, vec!["486674d8.jsonl"]);
}
