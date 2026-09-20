use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::exec::goal::brief::GoalBrief;
use crate::exec::goal::run_dir::{append_journal, scaffold_run, RunState};
use crate::goal::GoalSlug;

use super::{append_reseat_journal, read_reseat_prompt};

fn root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-goal-reseat-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn scaffold(root: &Path) {
    scaffold_run(
        root,
        "resume-a-goal",
        "run-1",
        &GoalBrief {
            title: "Resume a Goal".into(),
            objective: "Continue the durable record.".into(),
        },
        &["Inspect the durable state".into()],
        &RunState {
            phase: "running".into(),
            task_workers: BTreeMap::new(),
        },
    )
    .unwrap();
}

#[test]
fn priming_comes_from_durable_run_files_and_keeps_the_newest_journal_entries() {
    let root = root();
    scaffold(&root);
    for sequence in 1..=14 {
        append_journal(
            &root,
            "resume-a-goal",
            "run-1",
            sequence,
            "progress",
            &format!("durable entry {sequence}"),
        )
        .unwrap();
    }

    let prompt =
        read_reseat_prompt(&root, &GoalSlug::parse("resume-a-goal").unwrap(), "run-1").unwrap();

    assert!(prompt.contains("Continue the durable record."));
    assert!(prompt.contains("Inspect the durable state"));
    assert!(prompt.contains("\"phase\": \"running\""));
    assert!(!prompt.contains("## Journal 0001_progress.md"));
    assert!(prompt.contains("durable entry 14"));
    let _ = fs::remove_dir_all(root);
}

#[cfg(unix)]
#[test]
fn linked_artifacts_are_refused() {
    let root = root();
    let outside = root.join("outside.md");
    scaffold(&root);
    fs::write(&outside, "outside").unwrap();
    let task_path = root.join(".exec/goals/resume-a-goal/runs/run-1/tasks.md");
    fs::remove_file(&task_path).unwrap();
    std::os::unix::fs::symlink(&outside, task_path).unwrap();

    let error =
        read_reseat_prompt(&root, &GoalSlug::parse("resume-a-goal").unwrap(), "run-1").unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert_eq!(fs::read_to_string(outside).unwrap(), "outside");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn reseat_is_recorded_after_existing_journal_entries() {
    let root = root();
    scaffold(&root);
    append_journal(
        &root,
        "resume-a-goal",
        "run-1",
        1,
        "progress",
        "first durable entry",
    )
    .unwrap();

    append_reseat_journal(
        &root,
        &GoalSlug::parse("resume-a-goal").unwrap(),
        "run-1",
        2,
    )
    .unwrap();

    let journal = root.join(".exec/goals/resume-a-goal/runs/run-1/journal");
    assert_eq!(
        fs::read_to_string(journal.join("0002_reseat.md")).unwrap(),
        "A replacement parent continued this Run (restart 2)."
    );
    let _ = fs::remove_dir_all(root);
}
