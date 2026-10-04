//! The parse cache: unchanged files are not read again, changed ones are.

use std::fs;
use std::sync::atomic::Ordering;

use super::file_cache::FileCache;
use super::plan::{parse_plan_text, PlanDocument, PlanError};

const PLAN: &str = include_str!("plan/fixtures/valid/feature-planned--plan.md");

type PlanCache = FileCache<Result<PlanDocument, PlanError>>;

fn reads(cache: &PlanCache) -> usize {
    cache.reads.load(Ordering::Relaxed)
}

/// Parse as the plan scanner does, for folder `folder` and file `name`.
fn load(
    cache: &PlanCache,
    path: &std::path::Path,
    folder: &str,
    name: &str,
) -> std::io::Result<std::sync::Arc<super::file_cache::ParsedFile<Result<PlanDocument, PlanError>>>>
{
    cache.load(path, |text| parse_plan_text(folder, name, text))
}

#[test]
fn an_unchanged_file_is_parsed_once_and_a_changed_one_again() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("plan.md");
    fs::write(&path, PLAN).unwrap();
    let cache = PlanCache::default();

    let first = load(&cache, &path, "EXE-42-port", "plan.md").unwrap();
    let second = load(&cache, &path, "EXE-42-port", "plan.md").unwrap();
    assert_eq!(reads(&cache), 1);
    assert_eq!(first.revision(), second.revision());
    assert!(first.value.is_ok());

    // Same length, different content, and a distinct modification time even
    // on a file system with coarse timestamps.
    fs::write(&path, PLAN.replace("status: planned", "status: approve")).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000))
        .unwrap();
    let third = load(&cache, &path, "EXE-42-port", "plan.md").unwrap();

    assert_eq!(reads(&cache), 2);
    assert_ne!(third.revision(), first.revision());
    assert!(third.value.is_err());
}

#[test]
fn a_missing_file_is_not_found_and_a_directory_is_not_a_file() {
    let directory = tempfile::tempdir().unwrap();
    let cache = PlanCache::default();

    let missing = load(
        &cache,
        &directory.path().join("plan.md"),
        "EXE-1-a",
        "plan.md",
    );
    let folder = load(&cache, directory.path(), "EXE-1-a", "plan.md");

    assert_eq!(missing.unwrap_err().kind(), std::io::ErrorKind::NotFound);
    assert_eq!(folder.unwrap_err().kind(), std::io::ErrorKind::InvalidInput);
    assert_eq!(reads(&cache), 0);
}

#[cfg(unix)]
#[test]
fn a_link_or_a_fifo_is_refused_without_blocking() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("target.md");
    fs::write(&target, PLAN).unwrap();
    let link = directory.path().join("plan.md");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let fifo = directory.path().join("request.md");
    let name = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
    // SAFETY: `name` is a valid NUL-terminated path that outlives the call.
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let cache = PlanCache::default();

    for path in [&link, &fifo] {
        let error = load(&cache, path, "EXE-1-a", "plan.md").unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput, "{path:?}");
    }
}

#[test]
fn an_oversized_file_is_a_cached_unreadable_document() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("plan.md");
    fs::write(&path, "x".repeat(64 * 1024 + 1)).unwrap();
    let cache = PlanCache::default();

    assert!(load(&cache, &path, "EXE-1-a", "plan.md")
        .unwrap()
        .value
        .is_err());
    assert!(load(&cache, &path, "EXE-1-a", "plan.md")
        .unwrap()
        .value
        .is_err());
    assert_eq!(reads(&cache), 1);
}
