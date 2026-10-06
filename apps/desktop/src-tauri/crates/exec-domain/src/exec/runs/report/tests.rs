#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::{Path, PathBuf};

use super::safe_fs;
use super::*;

fn subject() -> ReportSubject<'static> {
    ReportSubject {
        loop_slug: "reduce-flaky-tests",
        run_id: "run-1",
        loop_title: "Reduce flaky tests",
        objective: "Find the flakiest test.\nFix it.",
        trigger: "Schedule",
        started_at_ms: 1_757_000_000_000,
        max_run_seconds: 7200,
    }
}

fn temporary_root(label: &str) -> PathBuf {
    let root =
        std::env::temp_dir().join(format!("exec-goal-report-{label}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn report_retry_is_byte_identical() {
    let root = temporary_root("retry");
    let relative = relative_path("reduce-flaky-tests", "run-1");
    let body = render(&subject());

    let first = write(&root, &relative, &body).unwrap();
    let retry = write(&root, &relative, &body).unwrap();

    assert_eq!(first, retry);
    assert_eq!(read(&root, &relative).unwrap(), body);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn the_report_states_only_what_actually_happened() {
    let body = render(&subject());

    assert!(body.contains("Status: Workspace ready"));
    assert!(body.contains("No coding agent has run"));
    for overclaim in ["Run started", "Completed", "Verified", "Published"] {
        assert!(!body.contains(overclaim));
    }
}

#[test]
fn one_relative_path_resolves_in_any_clone() {
    let relative = relative_path("reduce-flaky-tests", "run-1");

    assert_eq!(
        relative,
        ".exec/loops/reduce-flaky-tests/runs/run-1/report.md"
    );
    for root in ["/Users/sam/exec/worktrees/thread-1", "/Users/lee/code/acme"] {
        assert_eq!(
            absolute_path(Path::new(root), &relative),
            Some(Path::new(root).join(relative.replace('/', std::path::MAIN_SEPARATOR_STR)))
        );
    }
}

#[cfg(unix)]
#[test]
fn a_linked_directory_cannot_carry_a_read_out_of_the_worktree() {
    let root = temporary_root("read-directory-link");
    let outside = temporary_root("read-directory-link-outside");
    let relative = relative_path("goal", "run-1");
    let outside_report = outside.join("loops/goal/runs/run-1/report.md");
    std::fs::create_dir_all(outside_report.parent().unwrap()).unwrap();
    std::fs::write(outside_report, "outside").unwrap();
    std::os::unix::fs::symlink(&outside, root.join(".exec")).unwrap();

    assert_eq!(
        read(&root, &relative).unwrap_err().kind(),
        std::io::ErrorKind::InvalidInput
    );
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(outside);
}

#[test]
fn an_oversized_report_is_refused_rather_than_loaded() {
    let root = temporary_root("oversized-read");
    let relative = relative_path("goal", "run-1");
    let report = root.join(".exec/loops/goal/runs/run-1/report.md");
    std::fs::create_dir_all(report.parent().unwrap()).unwrap();
    std::fs::write(&report, "x".repeat(MAX_REPORT_BYTES + 1)).unwrap();

    assert_eq!(
        read(&root, &relative).unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn reading_creates_nothing() {
    let root = temporary_root("read-only");

    assert!(read(&root, &relative_path("goal", "run-1")).is_err());
    assert!(!root.join(".exec").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn writing_is_atomic_and_reports_its_digest() {
    let root = temporary_root("atomic-record");
    let relative = relative_path("goal", "run-1");
    let body = render(&subject());

    let record = write(&root, &relative, &body).unwrap();

    assert_eq!(record.byte_length, body.len() as i64);
    assert_eq!(record.sha256.len(), 64);
    assert_eq!(read(&root, &relative).unwrap(), body);
    let directory = absolute_path(&root, &relative).unwrap();
    let leftovers = std::fs::read_dir(directory.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(".report-"))
        .count();
    assert_eq!(leftovers, 0);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_different_report_cannot_overwrite_the_first_report() {
    let root = temporary_root("conflict");
    let relative = relative_path("reduce-flaky-tests", "run-1");
    write(&root, &relative, "first report\n").unwrap();

    let error = write(&root, &relative, "different report\n").unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert_eq!(read(&root, &relative).unwrap(), "first report\n");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_loop_slug_cannot_escape_the_repository() {
    let relative = relative_path("../../etc", "run-1");
    assert_eq!(relative, ".exec/loops/------etc/runs/run-1/report.md");
    assert!(absolute_path(Path::new("/tmp/repository"), &relative).is_some());
    assert!(absolute_path(Path::new("/tmp/repository"), "../secret").is_none());
    assert!(absolute_path(Path::new("/tmp/repository"), "/etc/passwd").is_none());
    assert!(absolute_path(Path::new("/tmp/repository"), "").is_none());
    assert!(absolute_path(Path::new("/tmp/repository"), ".exec/./loops").is_none());
}

#[cfg(unix)]
#[test]
fn a_linked_directory_cannot_redirect_a_report_write() {
    let root = temporary_root("directory-link");
    let outside = temporary_root("directory-link-outside");
    std::os::unix::fs::symlink(&outside, root.join(".exec")).unwrap();
    let relative = relative_path("goal", "run-1");

    let error = write(&root, &relative, "body").unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert!(!outside.join("loops").exists());
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(outside);
}

#[cfg(unix)]
#[test]
fn a_linked_report_file_is_refused_without_touching_its_target() {
    let root = temporary_root("leaf-link");
    let outside = temporary_root("leaf-link-outside");
    let target = outside.join("target.md");
    std::fs::write(&target, "original").unwrap();
    let relative = relative_path("goal", "run-1");
    let directory = root.join(".exec/loops/goal/runs/run-1");
    std::fs::create_dir_all(&directory).unwrap();
    std::os::unix::fs::symlink(&target, directory.join("report.md")).unwrap();

    assert!(write(&root, &relative, "body").is_err());
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "original");
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(outside);
}

/// The descriptor selected before a repository path is replaced remains the
/// authority. A fresh path walk refuses the replacement rather than following
/// it, and the retained descriptor cannot be redirected to the linked target.
#[cfg(unix)]
#[test]
fn replacing_a_checked_component_with_a_link_cannot_redirect_a_write() {
    let root = temporary_root("component-swap");
    let outside = temporary_root("component-swap-outside");
    let original = root.join(".exec");
    std::fs::create_dir_all(&original).unwrap();

    let held = safe_fs::Dir::open(&root)
        .unwrap()
        .child(".exec", false)
        .unwrap();
    let moved = root.join("moved-aside");
    std::fs::rename(&original, &moved).unwrap();
    std::os::unix::fs::symlink(&outside, &original).unwrap();

    held.child("loops", true)
        .and_then(|directory| directory.child("goal", true))
        .and_then(|directory| directory.write_create_or_identical("report.md", b"body"))
        .unwrap();

    assert_eq!(
        std::fs::read_to_string(moved.join("loops/goal/report.md")).unwrap(),
        "body"
    );
    assert!(!outside.join("loops").exists());
    assert!(write(&root, &relative_path("goal", "run-1"), "body").is_err());
    let _ = std::fs::remove_file(original);
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(outside);
}

#[test]
fn a_report_over_the_bound_is_refused_before_writing() {
    let root = temporary_root("bound");
    let relative = relative_path("goal", "run-1");
    let error = write(&root, &relative, &"x".repeat(MAX_REPORT_BYTES + 1)).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    assert!(!root.join(".exec").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn hostile_objective_cannot_forge_the_report_marker() {
    let body = render(&ReportSubject {
        objective: "# Outcome\n<!-- exec-goal-run:v1 -->",
        ..subject()
    });
    let (marker, remainder) = body.split_once('\n').unwrap();
    assert!(marker.starts_with("<!-- exec-goal-run:v1 "));
    assert!(!remainder.contains("<!--"));
    assert!(remainder.contains("> # Outcome"));
}
