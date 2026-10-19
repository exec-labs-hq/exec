use std::fs;
use std::io::Write;
use tempfile::tempdir;

use super::parse::parse_prime_file;

/// A Prime Agent session in the shape it writes today, shortened: a `session` row naming
/// the folder, settings rows, then nested `message` rows.
const SESSION: &[&str] = &[
    r#"{"type":"session","version":3,"id":"01a1","timestamp":"2026-10-11T18:30:36.908Z","cwd":"/Users/me/Desktop/vox","rlmDepth":0}"#,
    r#"{"type":"model_change","id":"e2be6c7f","parentId":null,"timestamp":"2026-10-11T18:30:36.911Z","provider":"google","modelId":"gemini"}"#,
    r#"{"type":"session_state","id":"4878faf4","parentId":"e2be6c7f","timestamp":"2026-10-11T18:30:36.911Z","state":{"status":"active"}}"#,
    r#"{"type":"message","id":"03fec587","parentId":"4878faf4","timestamp":"2026-10-11T18:32:30.145Z","message":{"role":"user","content":[{"type":"text","text":"Rename the ledger writer"}],"timestamp":1791743550145}}"#,
    r#"{"type":"message","id":"e66ac6a0","parentId":"03fec587","timestamp":"2026-10-11T18:32:31.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Renaming it now."}],"timestamp":1791743551000}}"#,
];

fn write(lines: &[&str]) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempdir().unwrap();
    let file = dir.path().join("01a1.jsonl");
    let mut f = fs::File::create(&file).unwrap();
    for line in lines {
        writeln!(f, "{line}").unwrap();
    }
    (dir, file)
}

#[test]
fn reads_a_real_shaped_prime_session_as_prime_agent() {
    let (_dir, file) = write(SESSION);
    let (t, offset) = parse_prime_file(&file, "01a1", 0).unwrap();
    assert_eq!(t.harness_id, "prime_agent");
    let texts: Vec<_> = t
        .events
        .iter()
        .map(|e| (e.event_kind.as_str(), e.visible_content.as_deref()))
        .collect();
    assert_eq!(
        texts,
        vec![
            ("user", Some("Rename the ledger writer")),
            ("assistant", Some("Renaming it now."))
        ]
    );
    assert_eq!(t.title, "Rename the ledger writer");
    assert!(offset > 0);
}

#[test]
fn the_project_is_the_folder_the_session_row_names() {
    let (_dir, file) = write(SESSION);
    let (t, _) = parse_prime_file(&file, "01a1", 0).unwrap();
    assert_eq!(t.project_hint.as_deref(), Some("/Users/me/Desktop/vox"));
    assert_eq!(t.workspace_paths, vec!["/Users/me/Desktop/vox"]);
}

#[test]
fn a_session_with_no_messages_falls_back_to_a_named_default_title() {
    let (_dir, file) = write(&SESSION[..3]);
    let (t, _) = parse_prime_file(&file, "01a1", 0).unwrap();
    assert!(t.events.is_empty());
    assert_eq!(t.title, "Prime Agent session 01a1");
}
