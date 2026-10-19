use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

use super::discover::discover_session_files;
use super::parse::parse_cursor_transcript;
use super::workspace::decode_workspace;

/// A Cursor agent transcript in the shape it writes, shortened. Rows carry a role and typed
/// blocks and nothing else: no ids, no timestamps and no folder. The person's request is
/// wrapped in `<user_query>`, after a `<timestamp>` note.
const TRANSCRIPT: &[&str] = &[
    r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Friday, Oct 2, 2026, 5:54 PM (UTC+5:30)</timestamp>\n<user_query>\nTurn the usage work into a canvas\n</user_query>"}]}}"#,
    r#"{"role":"assistant","message":{"content":[{"type":"text","text":"I'll check the SDK first."},{"type":"tool_use","name":"Read","input":{"path":"/Users/me/Desktop/vox/sdk.d.ts","limit":80}}]}}"#,
    r#"{"role":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}"#,
    r#"{"type":"turn_ended","status":"success"}"#,
];

/// `<cursor>/projects/<encoded folder>/agent-transcripts/<id>/<id>.jsonl`
fn write_transcript(cursor: &Path, encoded: &str, id: &str, lines: &[&str]) -> PathBuf {
    let dir = cursor
        .join("projects")
        .join(encoded)
        .join("agent-transcripts")
        .join(id);
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join(format!("{id}.jsonl"));
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    file
}

#[test]
fn reads_the_request_the_replies_and_the_tool_calls() {
    let dir = tempdir().unwrap();
    let file = write_transcript(dir.path(), "Users-me-Desktop-vox", "s1", TRANSCRIPT);
    let (t, offset) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    let summary: Vec<_> = t
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("user", Some("Turn the usage work into a canvas")),
            ("assistant", Some("I'll check the SDK first.")),
            ("tool_use", Some("/Users/me/Desktop/vox/sdk.d.ts")),
            ("assistant", Some("Done.")),
        ],
        "only the request inside <user_query> is the person's, and turn markers are not events"
    );
    assert_eq!(t.events[2].tool_name.as_deref(), Some("Read"));
    assert_eq!(t.title, "Turn the usage work into a canvas");
    assert!(offset > 0);
}

#[test]
fn events_are_keyed_by_where_they_sit_in_the_file_and_stay_put_when_a_scan_resumes() {
    let dir = tempdir().unwrap();
    let file = write_transcript(dir.path(), "Users-me-Desktop-vox", "s1", &TRANSCRIPT[..2]);
    let (_, offset) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    let mut f = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for line in &TRANSCRIPT[2..] {
        writeln!(f, "{line}").unwrap();
    }
    let (all, _) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    let (rest, _) =
        parse_cursor_transcript(&file, "s1", offset, Path::new("/nonexistent")).unwrap();
    assert_eq!(rest.events.len(), 1);
    assert_eq!(rest.events[0].logical_key, all.events[3].logical_key);
}

#[test]
fn an_assistant_row_repeated_back_to_back_is_one_message() {
    let dir = tempdir().unwrap();
    let reply = r#"{"role":"assistant","message":{"content":[{"type":"text","text":"Hi, what can I help with?"}]}}"#;
    let file = write_transcript(
        dir.path(),
        "Users-me-Desktop-vox",
        "s1",
        &[
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<user_query>\nhi\n</user_query>"}]}}"#,
            reply,
            reply,
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<user_query>\nhi again\n</user_query>"}]}}"#,
            reply,
        ],
    );
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    let kinds: Vec<_> = t.events.iter().map(|e| e.event_kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec!["user", "assistant", "user", "assistant"],
        "Cursor writes some replies twice; the same reply after a new request is a new message"
    );
}

#[test]
fn a_message_that_is_not_a_request_is_not_a_user_message() {
    let dir = tempdir().unwrap();
    let file = write_transcript(
        dir.path(),
        "Users-me-Desktop-vox",
        "s1",
        &[
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<manually_attached_skills>\nSkill: canvas\n</manually_attached_skills>"}]}}"#,
        ],
    );
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    assert!(t.events.is_empty());
}

#[test]
fn events_take_the_files_modified_time_because_the_transcript_has_none() {
    let dir = tempdir().unwrap();
    let file = write_transcript(dir.path(), "Users-me-Desktop-vox", "s1", TRANSCRIPT);
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    assert!(t.events.iter().all(|e| e.occurred_at > 0));
    assert_eq!(t.events[0].occurred_at, t.events[3].occurred_at);
}

#[test]
fn the_trust_marker_gives_the_exact_folder_when_present() {
    let dir = tempdir().unwrap();
    let file = write_transcript(dir.path(), "a-b-c", "s1", TRANSCRIPT);
    fs::write(
        dir.path()
            .join("projects")
            .join("a-b-c")
            .join(".workspace-trusted"),
        r#"{"workspacePath":"/exact/a/b-c"}"#,
    )
    .unwrap();
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, Path::new("/nonexistent")).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/exact/a/b-c"));
}

#[test]
fn the_project_is_the_folder_the_encoded_directory_name_leads_to() {
    let dir = tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    fs::create_dir_all(base.join("Users").join("me").join("Desktop").join("vox")).unwrap();
    let file = write_transcript(&base, "Users-me-Desktop-vox", "s1", TRANSCRIPT);
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, &base).unwrap();
    let expected = base
        .join("Users/me/Desktop/vox")
        .to_string_lossy()
        .to_string();
    assert_eq!(t.project_hint.as_deref(), Some(expected.as_str()));
}

#[test]
fn a_folder_that_no_longer_exists_gives_no_project() {
    let dir = tempdir().unwrap();
    let file = write_transcript(dir.path(), "Users-me-gone", "s1", TRANSCRIPT);
    let (t, _) = parse_cursor_transcript(&file, "s1", 0, dir.path()).unwrap();
    assert_eq!(t.project_hint, None);
}

#[test]
fn decoding_matches_names_the_way_cursor_wrote_them() {
    let dir = tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    for path in [
        "Users/me/Repo's/OpenMausBot",
        "Users/me/.ao/data/code-8",
        "Users/me/SE Assessment With Answer",
        "Users/me/a/b-c",
        "Users/me/a-b/c",
    ] {
        fs::create_dir_all(base.join(path)).unwrap();
    }
    let decode = |name: &str| {
        decode_workspace(&base, name)
            .map(|p| p.strip_prefix(&base).unwrap().to_string_lossy().to_string())
    };
    assert_eq!(
        decode("Users-me-Repo-s-OpenMausBot").as_deref(),
        Some("Users/me/Repo's/OpenMausBot")
    );
    assert_eq!(
        decode("Users-me-ao-data-code-8").as_deref(),
        Some("Users/me/.ao/data/code-8")
    );
    assert_eq!(
        decode("Users-me-SE-Assessment-With-Answer").as_deref(),
        Some("Users/me/SE Assessment With Answer")
    );
    assert!(
        decode("Users-me-a-b-c").is_some(),
        "either a/b-c or a-b/c is a real answer"
    );
    assert_eq!(decode("Users-me-nothing-here"), None);
    assert_eq!(decode("empty-window"), None);
}

#[test]
fn decoding_does_not_follow_symlinks() {
    let dir = tempdir().unwrap();
    let base = dir.path().canonicalize().unwrap();
    fs::create_dir_all(base.join("real")).unwrap();
    std::os::unix::fs::symlink(base.join("real"), base.join("link")).unwrap();
    assert_eq!(decode_workspace(&base, "link"), None);
    assert!(decode_workspace(&base, "real").is_some());
}

#[test]
fn discovery_finds_each_sessions_own_transcript_and_not_sub_agent_files() {
    let dir = tempdir().unwrap();
    let cursor = dir.path().canonicalize().unwrap();
    let main = write_transcript(&cursor, "Users-me-Desktop-vox", "s1", TRANSCRIPT);
    let sub = main.parent().unwrap().join("subagents");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("agent-1.jsonl"), "{}\n").unwrap();
    fs::write(main.parent().unwrap().join("notes.txt"), "x").unwrap();
    assert_eq!(discover_session_files(&cursor), vec![main]);
}
