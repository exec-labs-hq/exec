//! Scanner bounds, link safety, and file reads on real folders.

use std::fs;
use std::path::{Path, PathBuf};

use super::board::board_item;
use super::scan::{locate_folder, read_plan_file, scan_checkouts};
use super::MAX_FOLDERS;

pub(super) const FEATURE: &str = include_str!("fixtures/valid/feature-planned--plan.md");

/// A throwaway checkout, removed when dropped.
pub(super) struct Checkout {
    _guard: tempfile::TempDir,
    root: PathBuf,
}

impl std::ops::Deref for Checkout {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.root
    }
}

pub(super) fn checkout() -> Checkout {
    let guard = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(guard.path()).unwrap();
    fs::create_dir_all(root.join(".exec/plans")).unwrap();
    Checkout {
        _guard: guard,
        root,
    }
}

pub(super) fn paths(checkouts: &[&Checkout]) -> Vec<PathBuf> {
    checkouts
        .iter()
        .map(|checkout| checkout.root.clone())
        .collect()
}

pub(super) fn put(root: &Path, folder: &str, file: &str, text: &str) {
    let directory = root.join(".exec/plans").join(folder);
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join(file), text).unwrap();
}

/// A valid `plan.md` for folder `EXE-<n>-x` with a chosen status and time.
pub(super) fn plan(number: u32, status: &str, updated: &str) -> String {
    FEATURE
        .replace("EXE-42", &format!("EXE-{number}"))
        .replace("status: planned", &format!("status: {status}"))
        .replace("2026-10-02T14:02:00Z", updated)
}

#[test]
fn an_oversized_or_non_text_file_stays_listed_as_invalid() {
    let root = checkout();
    put(
        &root,
        "EXE-1-a",
        "plan.md",
        &plan(1, "planned", "2026-10-02T10:00:00Z"),
    );
    put(
        &root,
        "EXE-1-a",
        "technical-prd-01-x.md",
        &"x".repeat(64 * 1024 + 1),
    );
    fs::write(
        root.join(".exec/plans/EXE-1-a/design-prd-01-x.md"),
        [0xff, 0xfe],
    )
    .unwrap();

    let item = board_item(&scan_checkouts(&paths(&[&root])).plans[0]);

    assert_eq!(item.files.len(), 3);
    assert!(item.files.iter().filter(|f| f.status.is_none()).count() == 2);
}

#[test]
fn only_the_first_sixteen_files_are_read() {
    let root = checkout();
    put(
        &root,
        "EXE-1-a",
        "plan.md",
        &plan(1, "planned", "2026-10-02T10:00:00Z"),
    );
    for number in 0..20 {
        put(
            &root,
            "EXE-1-a",
            &format!("decision-d{number:02}.md"),
            "x\n",
        );
    }
    assert_eq!(scan_checkouts(&paths(&[&root])).plans[0].files.len(), 16);
}

#[test]
fn more_than_the_folder_cap_is_truncated() {
    let root = checkout();
    for number in 1..=MAX_FOLDERS + 1 {
        put(
            &root,
            &format!("EXE-{number}-p"),
            "plan.md",
            &plan(number as u32, "planned", "2026-10-02T10:00:00Z"),
        );
    }
    let scan = scan_checkouts(&paths(&[&root]));
    assert_eq!(scan.plans.len(), MAX_FOLDERS);
    assert!(scan.truncated);
}

#[cfg(unix)]
#[test]
fn linked_folders_and_files_are_skipped_and_never_followed() {
    use std::os::unix::fs::symlink;

    let root = checkout();
    let outside = checkout();
    put(
        &outside,
        "EXE-9-out",
        "plan.md",
        &plan(9, "planned", "2026-10-02T10:00:00Z"),
    );
    symlink(
        outside.join(".exec/plans/EXE-9-out"),
        root.join(".exec/plans/EXE-9-out"),
    )
    .unwrap();
    put(
        &root,
        "EXE-1-a",
        "plan.md",
        &plan(1, "planned", "2026-10-02T10:00:00Z"),
    );
    fs::write(outside.join("secret.md"), "secret").unwrap();
    symlink(
        outside.join("secret.md"),
        root.join(".exec/plans/EXE-1-a/request.md"),
    )
    .unwrap();

    let scan = scan_checkouts(&paths(&[&root]));

    assert_eq!(scan.plans.len(), 1);
    assert_eq!(scan.plans[0].folder, "EXE-1-a");
    assert_eq!(scan.plans[0].files.len(), 1);
    assert_eq!(locate_folder(&paths(&[&root]), "EXE-9-out"), None);
    let linked_plans = checkout();
    fs::remove_dir_all(linked_plans.join(".exec/plans")).unwrap();
    symlink(root.join(".exec/plans"), linked_plans.join(".exec/plans")).unwrap();
    assert!(scan_checkouts(&paths(&[&linked_plans])).plans.is_empty());
}

#[test]
fn a_checkout_without_plans_and_a_hostile_folder_name_are_ignored() {
    let empty = checkout();
    fs::remove_dir_all(empty.join(".exec")).unwrap();
    let root = checkout();
    put(&root, "not-a-key", "plan.md", "x\n");
    put(&root, "EXE-1-Upper", "plan.md", "x\n");

    assert!(scan_checkouts(&paths(&[&empty, &root])).plans.is_empty());
    for bad in ["../x", "EXE-1-a/../b", "EXE-1", ""] {
        assert_eq!(locate_folder(&paths(&[&root]), bad), None, "{bad}");
    }
}

#[test]
fn a_file_is_read_only_by_an_allowed_name() {
    let root = checkout();
    put(
        &root,
        "EXE-1-a",
        "plan.md",
        &plan(1, "planned", "2026-10-02T10:00:00Z"),
    );
    let directory = locate_folder(&paths(&[&root]), "EXE-1-a").unwrap();

    assert!(read_plan_file(&directory, "plan.md")
        .unwrap()
        .contains("exec: plan/v1"));
    for bad in [
        "../plan.md",
        "notes.md",
        "plan.md/../plan.md",
        "/etc/passwd",
        "",
    ] {
        assert!(read_plan_file(&directory, bad).is_err(), "{bad}");
    }
}

#[test]
fn files_are_listed_in_reading_order_with_the_request_last() {
    let root = checkout();
    for (file, text) in [
        ("request.md", "the request\n".to_string()),
        ("decision-keep-tab.md", "x\n".to_string()),
        ("design-prd-01-card.md", "x\n".to_string()),
        ("technical-prd-01-port.md", "x\n".to_string()),
        ("plan.md", plan(1, "planned", "2026-10-02T10:00:00Z")),
    ] {
        put(&root, "EXE-1-a", file, &text);
    }

    let names: Vec<_> = scan_checkouts(&paths(&[&root])).plans[0]
        .files
        .iter()
        .map(|file| file.name.clone())
        .collect();

    assert_eq!(
        names,
        [
            "plan.md",
            "technical-prd-01-port.md",
            "design-prd-01-card.md",
            "decision-keep-tab.md",
            "request.md"
        ]
    );
}
