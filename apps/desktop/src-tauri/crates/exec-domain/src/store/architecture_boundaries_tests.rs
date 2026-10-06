//! Plans and Reviews depend on files and the neutral checkouts module only.
//! They must never import Loops, Runs, Loops, or orchestration code.
//! Runs never import Loops: a Loop may own Runs, but a Run does not know it.

use std::fs;
use std::path::{Path, PathBuf};

use super::no_legacy_surface_tests::support::repository_root;

/// Source trees that must stay independent, relative to the repository root.
const PROTECTED_TREES: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-domain/src/exec/plan",
    "apps/desktop/src-tauri/crates/exec-domain/src/exec/review",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/plans",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/reviews",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/plans",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/reviews",
];

const PROTECTED_FILES: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-domain/src/store/plans.rs",
    "apps/desktop/src-tauri/crates/exec-domain/src/store/reviews.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/plans.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/reviews.rs",
    "apps/desktop/src-tauri/crates/exec-daemon/src/dispatch/artifact_errors.rs",
];

/// Module path segments a protected file may not import.
const FORBIDDEN_SEGMENTS: &[&str] = &["loops", "runs", "orchestration"];

/// Value types every store area may share, never the Loop store.
const SHARED_VALUE_PREFIXES: &[&str] = &["crate::loops::", "crate::runs::"];

fn is_test_source(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    name == "tests.rs" || name.ends_with("_tests.rs")
}

fn rust_files(directory: &Path, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, files);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") && !is_test_source(&path)
        {
            files.push(path);
        }
    }
}

/// The module path segments of one `use` statement, which may span lines.
fn forbidden_import(
    statement: &str,
    forbidden_segments: &[&'static str],
    exempt_prefixes: &[&str],
) -> Option<&'static str> {
    let body = statement
        .trim_start_matches("pub(crate) ")
        .trim_start_matches("pub ");
    let body = body.strip_prefix("use ")?;
    if exempt_prefixes
        .iter()
        .any(|prefix| body.starts_with(prefix))
    {
        return None;
    }
    let segments: Vec<&str> = body
        .split(|c: char| !(c.is_alphanumeric() || c == '_'))
        .filter(|segment| !segment.is_empty())
        .collect();
    forbidden_segments
        .iter()
        .find(|forbidden| segments.contains(forbidden))
        .copied()
}

fn violations(
    files: &[PathBuf],
    forbidden_segments: &[&'static str],
    exempt_prefixes: &[&str],
) -> Vec<String> {
    let mut found = Vec::new();
    for path in files {
        let text = fs::read_to_string(path).unwrap_or_default();
        let mut statement = String::new();
        for line in text.lines() {
            let trimmed = line.trim_start();
            if statement.is_empty()
                && !(trimmed.starts_with("use ")
                    || trimmed.starts_with("pub use ")
                    || trimmed.starts_with("pub(crate) use "))
            {
                continue;
            }
            statement.push_str(trimmed);
            statement.push(' ');
            if trimmed.ends_with(';') {
                if let Some(segment) =
                    forbidden_import(&statement, forbidden_segments, exempt_prefixes)
                {
                    found.push(format!(
                        "{} imports `{segment}`: {}",
                        path.display(),
                        statement.trim()
                    ));
                }
                statement.clear();
            }
        }
    }
    found
}

fn protected_files() -> Vec<PathBuf> {
    let root = repository_root();
    let mut files = Vec::new();
    for tree in PROTECTED_TREES {
        rust_files(&root.join(tree), &mut files);
    }
    files.extend(PROTECTED_FILES.iter().map(|file| root.join(file)));
    files
}

#[test]
fn plans_and_reviews_import_no_loop_run_or_orchestration_code() {
    let files = protected_files();
    assert!(files.len() > 5, "the protected trees were not found");
    let found = violations(&files, FORBIDDEN_SEGMENTS, &[]);
    assert!(
        found.is_empty(),
        "boundary violations:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_scan_detects_a_forbidden_import() {
    assert_eq!(
        forbidden_import(
            "use crate::store::loops::LoopRecord;",
            FORBIDDEN_SEGMENTS,
            &[]
        ),
        Some("loops")
    );
    assert_eq!(
        forbidden_import("use crate::orchestration::{a, b};", FORBIDDEN_SEGMENTS, &[]),
        Some("orchestration")
    );
    assert_eq!(
        forbidden_import(
            "use super::super::checkouts::ArtifactQueryError;",
            FORBIDDEN_SEGMENTS,
            &[]
        ),
        None
    );
    assert_eq!(
        forbidden_import(
            "use crate::exec::plan::parse_folder_name;",
            FORBIDDEN_SEGMENTS,
            &[]
        ),
        None
    );
}

#[test]
fn runs_import_nothing_from_loops() {
    let root = repository_root();
    let mut files = Vec::new();
    rust_files(
        &root.join("apps/desktop/src-tauri/crates/exec-domain/src/store/runs"),
        &mut files,
    );
    files.push(root.join("apps/desktop/src-tauri/crates/exec-domain/src/store/runs.rs"));
    assert!(files.len() > 5, "the Run store was not found");
    let found = violations(&files, &["loops"], SHARED_VALUE_PREFIXES);
    assert!(
        found.is_empty(),
        "boundary violations:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_runs_scan_catches_a_loop_store_import_but_not_shared_value_types() {
    let forbidden = ["loops"];
    assert_eq!(
        forbidden_import(
            "use super::super::loops::LoopRecord;",
            &forbidden,
            SHARED_VALUE_PREFIXES
        ),
        Some("loops")
    );
    assert_eq!(
        forbidden_import(
            "use crate::loops::LoopSlug;",
            &forbidden,
            SHARED_VALUE_PREFIXES
        ),
        None
    );
}
