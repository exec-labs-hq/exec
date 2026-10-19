//! Codex compresses older sessions to `<name>.jsonl.zst`. They are the only copy of those
//! sessions, so they must import, under the same id the plain file had.
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::tempdir;

use exec_agent_sources::adapters::codex::CodexAdapter;
use exec_agent_sources::contracts::SourceAdapter;
use exec_agent_sources::limits::MAX_SOURCE_FILE_BYTES;
use ruzstd::encoding::{compress_to_vec, CompressionLevel};

/// A real-shaped Codex rollout: a `session_meta` row naming the folder, then a user message.
fn rollout(prompt: &str) -> String {
    let meta = r#"{"timestamp":"2026-10-03T17:03:28.730Z","type":"session_meta","payload":{"id":"01a1","cwd":"/Users/me/Desktop/vox"}}"#;
    let user = format!(
        r#"{{"timestamp":"2026-10-03T17:03:30.000Z","type":"response_item","payload":{{"type":"message","role":"user","content":[{{"type":"input_text","text":"{prompt}"}}]}}}}"#
    );
    format!("{meta}\n{user}\n")
}

fn compress(text: &[u8]) -> Vec<u8> {
    compress_to_vec(text, CompressionLevel::Fastest)
}

fn sessions_dir(root: &Path) -> PathBuf {
    let dir = root.join("sessions").join("2026").join("10").join("03");
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn scan(root: &Path) -> Vec<exec_agent_sources::NormalizedTrajectory> {
    CodexAdapter
        .scan_incremental(root, None)
        .expect("the scan itself must not fail")
        .0
}

#[test]
fn a_compressed_session_imports_under_the_id_its_plain_file_had() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let dir = sessions_dir(&root);
    let text = rollout("Fix the retry test");
    fs::write(dir.join("rollout-2026-10-03T22-33-28-01a1.jsonl"), &text).unwrap();
    let plain = scan(&root);
    fs::remove_file(dir.join("rollout-2026-10-03T22-33-28-01a1.jsonl")).unwrap();
    fs::write(
        dir.join("rollout-2026-10-03T22-33-28-01a1.jsonl.zst"),
        compress(text.as_bytes()),
    )
    .unwrap();
    let compressed = scan(&root);

    assert_eq!(compressed.len(), 1);
    assert_eq!(
        compressed[0].native_session_id,
        "rollout-2026-10-03T22-33-28-01a1"
    );
    assert_eq!(compressed[0].native_session_id, plain[0].native_session_id);
    let keys = |t: &exec_agent_sources::NormalizedTrajectory| {
        t.events
            .iter()
            .map(|e| e.logical_key.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        keys(&compressed[0]),
        keys(&plain[0]),
        "a session compressed after import must not be imported twice"
    );
    assert_eq!(
        compressed[0].project_hint.as_deref(),
        Some("/Users/me/Desktop/vox")
    );
    assert_eq!(
        compressed[0].events[0].visible_content.as_deref(),
        Some("Fix the retry test")
    );
}

#[test]
fn a_compressed_file_is_read_once_and_then_left_alone() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    fs::write(
        sessions_dir(&root).join("rollout-a.jsonl.zst"),
        compress(rollout("hello").as_bytes()),
    )
    .unwrap();
    let (first, cursor) = CodexAdapter.scan_incremental(&root, None).unwrap();
    assert_eq!(first.len(), 1);
    let (second, _) = CodexAdapter
        .scan_incremental(&root, cursor.as_ref())
        .unwrap();
    assert!(
        second.is_empty(),
        "an unchanged archive is not decompressed again"
    );
}

#[test]
fn a_corrupt_archive_is_skipped_and_the_other_sessions_still_import() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let dir = sessions_dir(&root);
    fs::write(dir.join("rollout-a.jsonl"), rollout("first")).unwrap();
    fs::write(
        dir.join("rollout-b.jsonl.zst"),
        b"this is not a zstd frame at all",
    )
    .unwrap();
    let mut truncated = compress(rollout("cut short").as_bytes());
    truncated.truncate(truncated.len() / 2);
    fs::write(dir.join("rollout-c.jsonl.zst"), truncated).unwrap();
    fs::write(
        dir.join("rollout-d.jsonl.zst"),
        compress(rollout("last").as_bytes()),
    )
    .unwrap();

    let mut ids: Vec<_> = scan(&root)
        .into_iter()
        .map(|t| t.native_session_id)
        .collect();
    ids.sort();
    assert_eq!(ids, ["rollout-a", "rollout-d"]);
}

#[test]
fn an_archive_that_expands_past_the_size_limit_is_skipped_not_loaded() {
    let tmp = tempdir().unwrap();
    let root = fs::canonicalize(tmp.path()).unwrap();
    let dir = sessions_dir(&root);
    fs::write(dir.join("rollout-a.jsonl"), rollout("first")).unwrap();
    // A line of spaces: tiny when compressed, larger than the limit once decompressed.
    let mut bomb = rollout("bomb").into_bytes();
    bomb.extend(std::iter::repeat_n(
        b' ',
        MAX_SOURCE_FILE_BYTES as usize + 1024,
    ));
    bomb.push(b'\n');
    let bomb_path = dir.join("rollout-bomb.jsonl.zst");
    let compressed_bomb = compress(&bomb);
    fs::write(&bomb_path, &compressed_bomb).unwrap();

    let (first, cursor) = CodexAdapter.scan_incremental(&root, None).unwrap();
    let ids: Vec<_> = first.into_iter().map(|t| t.native_session_id).collect();
    assert_eq!(ids, ["rollout-a"]);
    assert_eq!(
        cursor
            .as_ref()
            .unwrap()
            .get_file_offset(&bomb_path.to_string_lossy()),
        compressed_bomb.len() as u64,
        "an oversized archive is checkpointed so later scans do not decompress it again"
    );
}
