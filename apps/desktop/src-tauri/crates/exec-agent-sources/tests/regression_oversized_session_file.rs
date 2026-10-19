//! One session file over the size limit must not stop the other sessions from importing.
use std::fs::{self, File};
use tempfile::tempdir;

use exec_agent_sources::adapters::codex::CodexAdapter;
use exec_agent_sources::contracts::SourceAdapter;
use exec_agent_sources::limits::MAX_SOURCE_FILE_BYTES;

fn session(id: &str, text: &str) -> String {
    format!(
        r#"{{"id":"{id}","type":"message","role":"user","timestamp":1727400000,"text":"{text}"}}"#
    ) + "\n"
}

#[test]
fn an_oversized_session_file_is_skipped_and_the_rest_are_imported() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let sessions = root.join("sessions");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(sessions.join("a.jsonl"), session("a", "first session")).unwrap();
    fs::write(sessions.join("c.jsonl"), session("c", "third session")).unwrap();
    // A sparse file reports its full size without using the disk.
    File::create(sessions.join("b_huge.jsonl"))
        .unwrap()
        .set_len(MAX_SOURCE_FILE_BYTES + 1)
        .unwrap();

    let (trajectories, cursor) = CodexAdapter
        .scan_incremental(&root, None)
        .expect("one oversized file must not fail the whole scan");

    let mut ids: Vec<_> = trajectories
        .iter()
        .map(|trajectory| trajectory.native_session_id.as_str())
        .collect();
    ids.sort_unstable();
    assert_eq!(ids, ["a", "c"]);
    let huge = sessions.join("b_huge.jsonl");
    assert_eq!(
        cursor
            .as_ref()
            .unwrap()
            .get_file_offset(&huge.to_string_lossy()),
        MAX_SOURCE_FILE_BYTES + 1,
        "an oversized file is checkpointed so later scans do not open it again"
    );
}
