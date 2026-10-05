#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::exec::loops::LoopBrief;
use crate::exec::runs::report::{self, ReportSubject};
use crate::exec::runs::run_dir::{append_journal, scaffold_run, RunState};
use crate::exec::runs::RecordBase;
use crate::loops::LoopSlug;

use super::*;

fn temporary_root(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "exec-goal-artifacts-{label}-{}",
        uuid::Uuid::new_v4()
    ));
    fs::create_dir_all(&root).unwrap();
    root
}

fn run() -> RunArtifactRef {
    RunArtifactRef::new(LoopSlug::parse("reduce-flaky-tests").unwrap(), "run-1").unwrap()
}

fn scaffold(root: &Path) {
    scaffold_run(
        root,
        RecordBase::Loop("reduce-flaky-tests"),
        "run-1",
        &LoopBrief {
            title: "Reduce flaky tests".into(),
            objective: "Find the unstable boundary.".into(),
        },
        &["Inspect the failure".into()],
        &RunState {
            phase: "running".into(),
            task_workers: BTreeMap::new(),
        },
    )
    .unwrap();
}

#[test]
fn journal_pages_are_ordered_and_capped_at_fifty() {
    let root = temporary_root("pagination");
    scaffold(&root);
    for sequence in 1..=51 {
        append_journal(
            &root,
            RecordBase::Loop("reduce-flaky-tests"),
            "run-1",
            sequence,
            "progress",
            &format!("entry {sequence}"),
        )
        .unwrap();
    }

    let first = read_journal_page(&root, &run(), None).unwrap();
    assert_eq!(first.entries.len(), MAX_JOURNAL_PAGE_ENTRIES);
    assert_eq!(first.entries.first().unwrap().sequence, 1);
    assert_eq!(first.entries.last().unwrap().sequence, 50);
    let second = read_journal_page(&root, &run(), first.next.as_ref()).unwrap();
    assert_eq!(second.entries.len(), 1);
    assert_eq!(second.entries[0].sequence, 51);
    assert_eq!(second.next, None);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn report_states_preserve_absence_and_bounds() {
    let root = temporary_root("report-state");
    scaffold(&root);
    let run = run();
    assert_eq!(read_run_report(&root, &run).unwrap(), RunReport::NotWritten);

    let relative = report::relative_path(run.loop_slug().unwrap().as_str(), run.run_id());
    report::write(
        &root,
        &relative,
        &report::render(&ReportSubject {
            loop_slug: run.loop_slug().unwrap().as_str(),
            run_id: run.run_id(),
            loop_title: "Reduce flaky tests",
            objective: "Find the unstable boundary.",
            trigger: "Schedule",
            started_at_ms: 1_757_000_000_000,
            max_run_seconds: 3600,
        }),
    )
    .unwrap();
    assert!(matches!(
        read_run_report(&root, &run).unwrap(),
        RunReport::Available { .. }
    ));

    fs::write(
        root.join(relative),
        "x".repeat(report::MAX_REPORT_BYTES + 1),
    )
    .unwrap();
    assert_eq!(read_run_report(&root, &run).unwrap(), RunReport::TooLarge);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn invalid_run_id_cannot_select_an_artifact_path() {
    let error = RunArtifactRef::new(LoopSlug::parse("goal").unwrap(), "../../outside").unwrap_err();

    assert_eq!(error, ArtifactIdentityError::InvalidRunId);
}

#[test]
fn unwritten_artifacts_are_an_empty_page_and_not_written_report() {
    let root = temporary_root("unwritten");
    let run = run();

    assert_eq!(
        read_journal_page(&root, &run, None).unwrap(),
        JournalPage {
            entries: Vec::new(),
            next: None,
        }
    );
    assert_eq!(read_run_report(&root, &run).unwrap(), RunReport::NotWritten);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn cursor_serializes_as_an_opaque_json_string() {
    let cursor = JournalCursor {
        sequence: 7,
        entry_name: "0007_progress.md".into(),
    };
    let json = serde_json::to_string(&cursor).unwrap();

    assert_eq!(
        serde_json::from_str::<JournalCursor>(&json).unwrap(),
        cursor
    );
    assert!(JournalCursor::decode("not-a-cursor").is_err());
}

#[cfg(unix)]
#[test]
fn a_linked_journal_entry_is_refused() {
    let root = temporary_root("journal-link");
    let outside = temporary_root("journal-link-outside");
    scaffold(&root);
    let target = outside.join("target.md");
    fs::write(&target, "outside").unwrap();
    std::os::unix::fs::symlink(
        &target,
        root.join(".exec/loops/reduce-flaky-tests/runs/run-1/journal/0001_progress.md"),
    )
    .unwrap();

    let error = read_journal_page(&root, &run(), None).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert_eq!(fs::read_to_string(target).unwrap(), "outside");
    let _ = fs::remove_dir_all(root);
    let _ = fs::remove_dir_all(outside);
}
