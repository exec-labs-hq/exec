use std::fs::{self, OpenOptions};
use std::io::Write;
use tempfile::tempdir;

use exec_agent_sources::adapters::codex::CodexAdapter;
use exec_agent_sources::contracts::SourceAdapter;
use exec_agent_sources::cursor::SourceCursor;

#[test]
fn test_multi_file_history_manifest_second_scan_reads_zero_bytes() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();

    let sessions_dir = root.join("sessions");
    fs::create_dir_all(&sessions_dir).unwrap();

    let file1 = sessions_dir.join("session_1.jsonl");
    let file2 = sessions_dir.join("session_2.jsonl");

    let line1 = r#"{"id":"evt1","type":"message","role":"user","timestamp":1727400000,"text":"hello from session 1"}"#;
    let line2 = r#"{"id":"evt2","type":"message","role":"user","timestamp":1727400010,"text":"hello from session 2"}"#;

    fs::write(&file1, format!("{line1}\n")).unwrap();
    fs::write(&file2, format!("{line2}\n")).unwrap();

    let adapter = CodexAdapter;

    // First scan: should discover both files and return 2 trajectories
    let (trajs1, cursor1) = adapter.scan_incremental(&root, None).unwrap();
    assert_eq!(
        trajs1.len(),
        2,
        "First scan should return trajectories for both files"
    );
    assert!(cursor1.is_some(), "Cursor must be returned");

    let cursor1 = cursor1.unwrap();
    match &cursor1 {
        SourceCursor::MultiFileManifest { checkpoints, .. } => {
            assert_eq!(checkpoints.len(), 2, "Checkpoints must track both files");
            for cp in checkpoints.values() {
                assert!(cp.byte_offset > 0, "Byte offset must be advanced");
                assert_eq!(cp.byte_offset, cp.file_size);
            }
        }
        other => panic!("Expected MultiFileManifest cursor, got {:?}", other),
    }

    // Second scan with cursor: must return 0 trajectories (0 bytes re-read)
    let (trajs2, cursor2) = adapter.scan_incremental(&root, Some(&cursor1)).unwrap();
    assert!(
        trajs2.is_empty(),
        "Second scan with unchanged files must return 0 trajectories (no bytes re-read)"
    );
    assert!(cursor2.is_some(), "Cursor must be preserved");

    // Append to file2 only
    let line3 = r#"{"id":"evt3","type":"tool_call","role":"assistant","tool_name":"read_file","timestamp":1727400020,"text":"tool invoked"}"#;
    let mut f2 = OpenOptions::new().append(true).open(&file2).unwrap();
    writeln!(f2, "{line3}").unwrap();
    drop(f2);

    // Third scan: should ONLY ingest the new event from session_2
    let (trajs3, cursor3) = adapter.scan_incremental(&root, cursor2.as_ref()).unwrap();
    assert_eq!(trajs3.len(), 1, "Only file2 had new data");
    assert_eq!(trajs3[0].native_session_id, "session_2");
    assert_eq!(trajs3[0].events.len(), 1);
    assert_eq!(
        trajs3[0].events[0].visible_content.as_deref(),
        Some("tool invoked")
    );

    // Verify session_1 was not re-read
    match cursor3.unwrap() {
        SourceCursor::MultiFileManifest { checkpoints, .. } => {
            assert_eq!(checkpoints.len(), 2);
        }
        other => panic!("Expected MultiFileManifest cursor, got {:?}", other),
    }
}

#[test]
fn test_file_shrinkage_resets_offset_and_reingests() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let sessions_dir = root.join("sessions");
    fs::create_dir_all(&sessions_dir).unwrap();

    let file = sessions_dir.join("session_shrink.jsonl");

    let line1 = r#"{"id":"evt1","type":"message","role":"user","timestamp":1727400000,"text":"first long line of content"}"#;
    let line2 = r#"{"id":"evt2","type":"message","role":"user","timestamp":1727400010,"text":"second long line of content"}"#;

    fs::write(&file, format!("{line1}\n{line2}\n")).unwrap();

    let adapter = CodexAdapter;
    let (trajs1, cursor1) = adapter.scan_incremental(&root, None).unwrap();
    assert_eq!(trajs1.len(), 1);
    assert_eq!(trajs1[0].events.len(), 2);

    let cursor1 = cursor1.unwrap();

    // Now truncate the file so it only contains a shorter event (shrunk size)
    let short_line =
        r#"{"id":"evt3","type":"message","role":"user","timestamp":1727400020,"text":"truncated"}"#;
    fs::write(&file, format!("{short_line}\n")).unwrap();

    // Second scan with cursor: must detect shrink, reset start_offset to 0, and ingest evt3
    let (trajs2, cursor2) = adapter.scan_incremental(&root, Some(&cursor1)).unwrap();
    assert_eq!(
        trajs2.len(),
        1,
        "Truncated file must be re-scanned from beginning rather than skipped"
    );
    assert_eq!(trajs2[0].events.len(), 1);
    assert_eq!(trajs2[0].events[0].logical_key, "session_shrink:evt3");

    // Third scan with updated cursor: 0 bytes re-read
    let (trajs3, _) = adapter.scan_incremental(&root, cursor2.as_ref()).unwrap();
    assert!(
        trajs3.is_empty(),
        "Subsequent scan after shrink must read 0 bytes"
    );
}

#[test]
fn test_same_path_replacement_resets_offset_and_reingests() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let sessions_dir = root.join("sessions");
    fs::create_dir_all(&sessions_dir).unwrap();

    let file = sessions_dir.join("session_replaced.jsonl");

    let original = r#"{"id":"orig1","type":"message","role":"user","timestamp":1727400000,"text":"initial session contents"}"#;
    fs::write(&file, format!("{original}\n")).unwrap();

    let adapter = CodexAdapter;
    let (trajs1, cursor1) = adapter.scan_incremental(&root, None).unwrap();
    assert_eq!(trajs1.len(), 1);
    assert_eq!(trajs1[0].events[0].logical_key, "session_replaced:orig1");

    let cursor1 = cursor1.unwrap();

    // Replace the file at the exact same path with new content of identical or similar size
    let replaced = r#"{"id":"repl1","type":"message","role":"user","timestamp":1727400050,"text":"replaced session contents"}"#;
    // Remove and recreate (new inode and different header fingerprint)
    fs::remove_file(&file).unwrap();
    fs::write(&file, format!("{replaced}\n")).unwrap();

    // Second scan: must detect replacement, reset start_offset to 0, and ingest repl1
    let (trajs2, cursor2) = adapter.scan_incremental(&root, Some(&cursor1)).unwrap();
    assert_eq!(
        trajs2.len(),
        1,
        "Replaced file must be re-scanned from beginning rather than skipped"
    );
    assert_eq!(trajs2[0].events[0].logical_key, "session_replaced:repl1");

    // Third scan: 0 bytes re-read
    let (trajs3, _) = adapter.scan_incremental(&root, cursor2.as_ref()).unwrap();
    assert!(
        trajs3.is_empty(),
        "Subsequent scan after replacement must read 0 bytes"
    );
}
