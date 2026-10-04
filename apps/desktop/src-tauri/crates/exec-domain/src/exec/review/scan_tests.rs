//! Scanning `.exec/reviews/` across checkouts.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use super::parse_tests::VALID;
use super::scan::{report_names, scan_reviews};
use super::view::{newest_by_plan, report_view};

/// Write report `id` about `plan` into `checkout`. Of its two findings, one
/// is open, or both when `both_open`.
fn write_report(
    checkout: &Path,
    id: &str,
    plan: &str,
    both_open: bool,
    modified_s: u64,
) -> PathBuf {
    let directory = checkout.join(".exec/reviews");
    fs::create_dir_all(&directory).unwrap();
    let mut text = VALID
        .replace("20261003-143015-ab12", id)
        .replace("plan: EXE-12-login-token", &format!("plan: {plan}"));
    if both_open {
        text = text.replace("- [x] R2", "- [ ] R2");
    }
    let path = directory.join(format!("{id}.md"));
    fs::write(&path, text).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1_800_000_000 + modified_s))
        .unwrap();
    path
}

#[test]
fn reports_are_newest_first_and_a_shared_file_is_listed_once() {
    let main = tempfile::tempdir().unwrap();
    let worktree = tempfile::tempdir().unwrap();
    write_report(main.path(), "20261001-090000-aaaa", "none", false, 0);
    write_report(
        main.path(),
        "20261003-090000-bbbb",
        "EXE-12-login-token",
        true,
        0,
    );
    // The worktree ticked one finding later, so its copy wins.
    write_report(
        worktree.path(),
        "20261003-090000-bbbb",
        "EXE-12-login-token",
        false,
        60,
    );

    let scan = scan_reviews(&[main.path().to_path_buf(), worktree.path().to_path_buf()]);

    let ids: Vec<&str> = scan
        .reports
        .iter()
        .map(|report| report.id.as_str())
        .collect();
    assert_eq!(ids, ["20261003-090000-bbbb", "20261001-090000-aaaa"]);
    assert_eq!(scan.reports[0].checkout, 1);
    assert_eq!(report_view(&scan.reports[0]).open_count, 1);
    assert!(!scan.truncated);
}

#[test]
fn only_the_newest_valid_review_of_a_plan_counts() {
    let checkout = tempfile::tempdir().unwrap();
    write_report(
        checkout.path(),
        "20261001-090000-aaaa",
        "EXE-12-login-token",
        true,
        0,
    );
    write_report(
        checkout.path(),
        "20261002-090000-bbbb",
        "EXE-12-login-token",
        false,
        0,
    );
    let broken = write_report(
        checkout.path(),
        "20261003-090000-cccc",
        "EXE-12-login-token",
        false,
        0,
    );
    fs::write(&broken, "not a report").unwrap();

    let scan = scan_reviews(&[checkout.path().to_path_buf()]);
    let digests = newest_by_plan(&scan.reports);

    let digest = &digests["EXE-12-login-token"];
    assert_eq!(digest.id, "20261002-090000-bbbb");
    assert_eq!((digest.open_count, digest.total_count), (1, 2));
    let invalid = report_view(&scan.reports[0]);
    assert_eq!(
        invalid.invalid_reason.as_deref(),
        Some("The header must be lines 1 to 8, between two --- lines (line 1)")
    );
    assert!(invalid.findings.is_empty());
}

#[test]
fn other_files_and_a_missing_directory_are_ignored() {
    let checkout = tempfile::tempdir().unwrap();
    let empty = tempfile::tempdir().unwrap();
    write_report(checkout.path(), "20261001-090000-aaaa", "none", false, 0);
    fs::write(checkout.path().join(".exec/reviews/notes.md"), "x").unwrap();
    fs::create_dir(
        checkout
            .path()
            .join(".exec/reviews/20261002-090000-dddd.md"),
    )
    .unwrap();

    let scan = scan_reviews(&[empty.path().to_path_buf(), checkout.path().to_path_buf()]);

    assert_eq!(scan.reports.len(), 1);
    assert_eq!(
        report_names(checkout.path())
            .into_iter()
            .collect::<Vec<_>>(),
        ["20261001-090000-aaaa.md", "20261002-090000-dddd.md"]
    );
}

#[cfg(unix)]
#[test]
fn a_linked_reviews_directory_or_report_is_never_followed() {
    let outside = tempfile::tempdir().unwrap();
    write_report(outside.path(), "20261001-090000-aaaa", "none", false, 0);
    let linked_directory = tempfile::tempdir().unwrap();
    fs::create_dir(linked_directory.path().join(".exec")).unwrap();
    std::os::unix::fs::symlink(
        outside.path().join(".exec/reviews"),
        linked_directory.path().join(".exec/reviews"),
    )
    .unwrap();
    let linked_file = tempfile::tempdir().unwrap();
    fs::create_dir_all(linked_file.path().join(".exec/reviews")).unwrap();
    std::os::unix::fs::symlink(
        outside.path().join(".exec/reviews/20261001-090000-aaaa.md"),
        linked_file
            .path()
            .join(".exec/reviews/20261002-090000-bbbb.md"),
    )
    .unwrap();

    let scan = scan_reviews(&[
        linked_directory.path().to_path_buf(),
        linked_file.path().to_path_buf(),
    ]);

    assert!(scan.reports.is_empty());
}
