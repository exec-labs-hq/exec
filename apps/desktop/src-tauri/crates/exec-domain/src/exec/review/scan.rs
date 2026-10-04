//! Read-only scan of `.exec/reviews/` across a project's checkouts.
//!
//! The same safety rules as the plan scanner: every name is validated before
//! it becomes a path, the directory goes through `resolve_exec_directory`, and
//! links and non-regular files are skipped, never followed. Parsed reports are
//! remembered by file identity, so an unchanged list costs directory listings
//! and file opens only.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use super::{parse_report, parse_report_name, ReviewError, ReviewErrorCode, ReviewReport};
use crate::exec::file_cache::{FileCache, ParsedFile};
use crate::exec::plan::MAX_CHECKOUTS;
use crate::exec::resolve_exec_directory;

const SCAN_ERROR: &str = "the reviews directory is not inside the checkout";

/// Newest reports read per checkout. Older ones are history nobody scans.
pub const MAX_REPORTS_PER_CHECKOUT: usize = 200;
/// Most directory entries looked at per checkout, valid or not.
const MAX_DIRECTORY_ENTRIES: usize = 10_000;

type Parsed = Result<ReviewReport, ReviewError>;

/// One report file, from the checkout whose copy is shown.
#[derive(Debug, Clone)]
pub struct ScannedReport {
    /// Index into the scanned checkouts.
    pub checkout: usize,
    /// `<id>.md`
    pub name: String,
    pub id: String,
    /// Changes whenever the file does.
    pub revision: String,
    pub report: Parsed,
}

#[derive(Debug, Default)]
pub struct ReviewScan {
    /// Newest first, one per file name.
    pub reports: Vec<ScannedReport>,
    /// A checkout held more reports than are scanned.
    pub truncated: bool,
}

/// Scan every checkout. A report present in several checkouts is one report:
/// the most recently modified copy wins, because a finding is ticked in one
/// checkout at a time. On a tie the earlier checkout wins.
pub fn scan_reviews(checkouts: &[PathBuf]) -> ReviewScan {
    let mut truncated = false;
    let mut winners: BTreeMap<String, (u128, ScannedReport)> = BTreeMap::new();
    for (index, checkout) in checkouts.iter().take(MAX_CHECKOUTS).enumerate() {
        let Some(directory) = reviews_directory(checkout) else {
            continue;
        };
        let (names, more) = newest_names(&directory);
        truncated |= more;
        for name in names {
            let Some((modified_ns, scanned)) = scanned_report(&directory, index, name) else {
                continue;
            };
            let replaces = winners
                .get(&scanned.name)
                .is_none_or(|(current, _)| modified_ns > *current);
            if replaces {
                winners.insert(scanned.name.clone(), (modified_ns, scanned));
            }
        }
    }
    let mut reports: Vec<ScannedReport> = winners.into_values().map(|(_, report)| report).collect();
    reports.sort_by(|a, b| b.id.cmp(&a.id));
    ReviewScan { reports, truncated }
}

/// Every valid report file name in one checkout, without reading any file.
pub fn report_names(checkout: &Path) -> BTreeSet<String> {
    reviews_directory(checkout)
        .map(|directory| list_names(&directory).into_iter().collect())
        .unwrap_or_default()
}

/// The canonical, non-link reviews directory of a checkout, if it has one.
fn reviews_directory(checkout: &Path) -> Option<PathBuf> {
    resolve_exec_directory(checkout, &[".exec", "reviews"], false, SCAN_ERROR).ok()
}

/// Valid report names, newest first, at most `MAX_REPORTS_PER_CHECKOUT`.
fn newest_names(directory: &Path) -> (Vec<String>, bool) {
    let mut names = list_names(directory);
    names.sort_by(|a, b| b.cmp(a));
    let truncated = names.len() > MAX_REPORTS_PER_CHECKOUT;
    names.truncate(MAX_REPORTS_PER_CHECKOUT);
    (names, truncated)
}

fn list_names(directory: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .take(MAX_DIRECTORY_ENTRIES)
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| parse_report_name(name).is_some())
        .collect()
}

/// `None` skips a missing, linked, or non-regular file; an unreadable one stays listed.
fn scanned_report(
    directory: &Path,
    checkout: usize,
    name: String,
) -> Option<(u128, ScannedReport)> {
    let id = parse_report_name(&name)?.to_string();
    let (modified_ns, revision, report) = match load(directory, &name, &id) {
        Ok(parsed) => (
            parsed.modified_ns(),
            parsed.revision(),
            parsed.value.clone(),
        ),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput
            ) =>
        {
            return None
        }
        Err(_) => (
            0,
            String::new(),
            Err(ReviewError::new(ReviewErrorCode::FileUnreadable)),
        ),
    };
    Some((
        modified_ns,
        ScannedReport {
            checkout,
            name,
            id,
            revision,
            report,
        },
    ))
}

fn load(directory: &Path, name: &str, id: &str) -> io::Result<Arc<ParsedFile<Parsed>>> {
    static CACHE: OnceLock<FileCache<Parsed>> = OnceLock::new();
    CACHE
        .get_or_init(FileCache::default)
        .load(&directory.join(name), |text| match text {
            Some(text) => parse_report(id, text),
            None => Err(ReviewError::new(ReviewErrorCode::FileUnreadable)),
        })
}
