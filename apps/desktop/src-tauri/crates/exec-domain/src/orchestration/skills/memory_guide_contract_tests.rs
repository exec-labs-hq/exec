//! The published guide exposes exactly the supported checked-note workflow.
use super::{catalog::skill_files, publish_first_use};
use crate::store::Store;
use std::fs;

#[test]
fn published_memory_guide_exposes_only_the_three_note_tools() {
    let home = tempfile::tempdir().unwrap();
    fs::create_dir_all(home.path().join(".agents")).unwrap();
    publish_first_use(&Store::open_in_memory().unwrap(), home.path(), 1);
    let guide = home.path().join(".agents/skills/exec-memory-guide");
    for file in skill_files("exec-memory-guide").unwrap() {
        let text = fs::read_to_string(guide.join(file.path)).unwrap();
        for retired in [
            "memory_search",
            "memory_get",
            "memory_feedback",
            "trajectory_outcome",
        ] {
            assert!(
                !text.contains(retired),
                "{} still advertises {retired}",
                file.path
            );
        }
    }
    let reference = fs::read_to_string(guide.join("tool-reference.md")).unwrap();
    let tools: Vec<_> = reference
        .lines()
        .filter_map(|line| line.strip_prefix("## "))
        .collect();
    assert_eq!(
        tools,
        ["memory_overview", "memory_retrieve", "memory_remember"]
    );
    assert!(reference.contains("read_token"));
    assert!(reference.contains("expected_revision"));
    assert!(reference.contains("expected_content_hash"));
    assert!(reference.contains("Retrieve again and reconcile"));
}
