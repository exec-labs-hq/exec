//! Read-only scan of `.exec/plans/` across a project's checkouts.
//!
//! Every path is built from names this module validated, and every directory
//! goes through `resolve_exec_directory`, so a link can never redirect a read.
//! Symlinked folders and files are skipped, never followed. Parsed files are
//! remembered by identity, so an unchanged board costs directory listings and
//! file opens only.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use super::{
    parse_file_name, parse_folder_name, parse_plan_text, FileKind, PlanDocument, PlanError,
    PlanErrorCode, PlanStatus, MAX_CHECKOUTS, MAX_FILES_PER_FOLDER, MAX_FOLDERS,
};
use crate::exec::file_cache::{read_regular_text, FileCache, ParsedFile};
use crate::exec::resolve_exec_directory;

const SCAN_ERROR: &str = "the plans directory is not inside the checkout";
const PLAN_FILE: &str = "plan.md";

/// One file of a plan folder, parsed.
#[derive(Debug, Clone)]
pub struct ScannedFile {
    pub name: String,
    pub kind: FileKind,
    /// Changes whenever the file does.
    pub revision: String,
    pub document: Result<PlanDocument, PlanError>,
}

/// One plan folder as the board sees it: the winning checkout's copy.
#[derive(Debug, Clone)]
pub struct ScannedPlan {
    /// Index into the scanned checkouts of the copy the board shows.
    pub checkout: usize,
    pub folder: String,
    pub id: String,
    /// `plan.md`, or why it is not valid (including `plan_missing`).
    pub plan: Result<PlanDocument, PlanError>,
    pub files: Vec<ScannedFile>,
}

#[derive(Debug, Default)]
pub struct ScanResult {
    pub plans: Vec<ScannedPlan>,
    pub truncated: bool,
}

/// What decides which checkout's copy of a folder the board shows.
#[derive(Debug, PartialEq, Eq)]
struct Candidate {
    checkout: usize,
    modified_ns: u128,
    updated: String,
    lane: PlanStatus,
}

impl Candidate {
    /// The most recently edited `plan.md` wins, because a hand edit does not
    /// touch the `updated` line. Then the newer `updated`, then the later
    /// lane, then the earlier checkout.
    fn beats(&self, other: &Self) -> bool {
        self.rank() > other.rank()
    }

    fn rank(&self) -> (u128, &str, PlanStatus, std::cmp::Reverse<usize>) {
        (
            self.modified_ns,
            &self.updated,
            self.lane,
            std::cmp::Reverse(self.checkout),
        )
    }
}

/// Scan every checkout and merge same-named folders into one plan each.
pub fn scan_checkouts(checkouts: &[PathBuf]) -> ScanResult {
    let mut truncated = false;
    let mut winners: BTreeMap<String, Candidate> = BTreeMap::new();
    for (index, checkout) in checkouts.iter().take(MAX_CHECKOUTS).enumerate() {
        let (folders, more) = list_folders(checkout);
        truncated |= more;
        for folder in folders {
            let Some(candidate) = candidate_for(checkout, &folder, index) else {
                continue;
            };
            if winners
                .get(&folder)
                .is_none_or(|current| candidate.beats(current))
            {
                winners.insert(folder, candidate);
            }
        }
    }
    let mut ranked: Vec<(String, Candidate)> = winners.into_iter().collect();
    ranked.sort_by(|a, b| b.1.updated.cmp(&a.1.updated).then_with(|| a.0.cmp(&b.0)));
    if ranked.len() > MAX_FOLDERS {
        truncated = true;
        ranked.truncate(MAX_FOLDERS);
    }
    let plans = ranked
        .into_iter()
        .filter_map(|(folder, candidate)| scan_folder(checkouts, candidate.checkout, &folder))
        .collect();
    ScanResult { plans, truncated }
}

/// Most directory entries read per checkout when looking for the highest key.
const MAX_KEY_SCAN_ENTRIES: usize = 10_000;

/// The highest `<n>` of any `EXE-<n>-<slug>` plan folder in these checkouts,
/// or 0. New Loop keys start above it, so a plan that arrived with a pull
/// never shares its key with a plan created here afterwards.
pub fn highest_plan_number(checkouts: &[PathBuf]) -> u64 {
    checkouts
        .iter()
        .take(MAX_CHECKOUTS)
        .filter_map(|checkout| {
            resolve_exec_directory(checkout, &[".exec", "plans"], false, SCAN_ERROR).ok()
        })
        .filter_map(|plans| fs::read_dir(plans).ok())
        .flat_map(|entries| entries.take(MAX_KEY_SCAN_ENTRIES).filter_map(Result::ok))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|name| {
            let id = parse_folder_name(&name).ok()?;
            id.strip_prefix("EXE-")?.parse::<u64>().ok()
        })
        .max()
        .unwrap_or(0)
}

/// The directory of the copy of `folder` that the board shows, if any.
pub fn locate_folder(checkouts: &[PathBuf], folder: &str) -> Option<PathBuf> {
    parse_folder_name(folder).ok()?;
    let mut best: Option<Candidate> = None;
    for (index, checkout) in checkouts.iter().take(MAX_CHECKOUTS).enumerate() {
        let Some(candidate) = candidate_for(checkout, folder, index) else {
            continue;
        };
        if best.as_ref().is_none_or(|current| candidate.beats(current)) {
            best = Some(candidate);
        }
    }
    best.and_then(|candidate| folder_directory(&checkouts[candidate.checkout], folder))
}

/// The path of one allowed file of an already located folder directory.
fn plan_file_path(directory: &Path, file: &str) -> io::Result<PathBuf> {
    parse_file_name(file)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.code.as_str()))?;
    Ok(directory.join(file))
}

/// Read one allowed file of an already located folder directory.
pub fn read_plan_file(directory: &Path, file: &str) -> io::Result<String> {
    read_regular_text(&plan_file_path(directory, file)?)
}

/// Valid folder names under `<checkout>/.exec/plans`, sorted, capped.
fn list_folders(checkout: &Path) -> (Vec<String>, bool) {
    let Ok(plans) = resolve_exec_directory(checkout, &[".exec", "plans"], false, SCAN_ERROR) else {
        return (Vec::new(), false);
    };
    let Ok(entries) = fs::read_dir(plans) else {
        return (Vec::new(), false);
    };
    let mut folders: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| parse_folder_name(name).is_ok())
        .collect();
    folders.sort();
    let truncated = folders.len() > MAX_FOLDERS;
    folders.truncate(MAX_FOLDERS);
    (folders, truncated)
}

/// The canonical, non-link directory for a folder, or `None` to skip it.
fn folder_directory(checkout: &Path, folder: &str) -> Option<PathBuf> {
    resolve_exec_directory(checkout, &[".exec", "plans", folder], false, SCAN_ERROR).ok()
}

/// `None` when this checkout has no usable directory for the folder.
fn candidate_for(checkout: &Path, folder: &str, index: usize) -> Option<Candidate> {
    let directory = folder_directory(checkout, folder)?;
    let plan = load(&directory, folder, PLAN_FILE).ok();
    let document = plan.as_ref().and_then(|plan| plan.value.as_ref().ok());
    Some(Candidate {
        checkout: index,
        modified_ns: plan.as_ref().map_or(0, |plan| plan.modified_ns()),
        updated: document
            .and_then(PlanDocument::updated)
            .unwrap_or_default()
            .to_string(),
        lane: document
            .and_then(PlanDocument::status)
            .unwrap_or(PlanStatus::Drafting),
    })
}

/// Read and parse every allowed file of one folder, at most 16.
fn scan_folder(checkouts: &[PathBuf], checkout: usize, folder: &str) -> Option<ScannedPlan> {
    let id = parse_folder_name(folder).ok()?.to_string();
    let directory = folder_directory(&checkouts[checkout], folder)?;
    let mut names: Vec<(String, FileKind)> = fs::read_dir(&directory)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|name| parse_file_name(&name).ok().map(|kind| (name, kind)))
        .collect();
    names.sort_by(|a, b| {
        display_rank(&a.1)
            .cmp(&display_rank(&b.1))
            .then(a.0.cmp(&b.0))
    });
    let files: Vec<ScannedFile> = names
        .into_iter()
        .filter_map(|(name, kind)| scanned_file(&directory, folder, name, kind))
        .take(MAX_FILES_PER_FOLDER)
        .collect();
    // `plan.md` sorts first, so it is never cut by the cap. A missing or
    // linked one leaves the folder without a usable plan.
    let plan = files
        .iter()
        .find(|file| file.kind == FileKind::Plan)
        .map_or(Err(PlanError::new(PlanErrorCode::PlanMissing)), |file| {
            file.document.clone()
        });
    Some(ScannedPlan {
        checkout,
        folder: folder.to_string(),
        id,
        plan,
        files,
    })
}

/// `None` skips a missing, linked, or non-regular file; an unreadable one stays listed.
fn scanned_file(
    directory: &Path,
    folder: &str,
    name: String,
    kind: FileKind,
) -> Option<ScannedFile> {
    let parsed = match load(directory, folder, &name) {
        Ok(parsed) => parsed,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput
            ) =>
        {
            return None
        }
        Err(_) => {
            return Some(ScannedFile {
                name,
                kind,
                revision: String::new(),
                document: Err(PlanError::new(PlanErrorCode::FileUnreadable)),
            })
        }
    };
    Some(ScannedFile {
        name,
        kind,
        revision: parsed.revision(),
        document: parsed.value.clone(),
    })
}

type PlanFile = ParsedFile<Result<PlanDocument, PlanError>>;

fn load(directory: &Path, folder: &str, name: &str) -> io::Result<Arc<PlanFile>> {
    static CACHE: OnceLock<FileCache<Result<PlanDocument, PlanError>>> = OnceLock::new();
    CACHE
        .get_or_init(FileCache::default)
        .load(&directory.join(name), |text| {
            parse_plan_text(folder, name, text)
        })
}

/// Reading order: the plan, its PRDs, decisions, then the original request.
fn display_rank(kind: &FileKind) -> u8 {
    match kind {
        FileKind::Plan => 0,
        FileKind::TechnicalPrd { .. } => 1,
        FileKind::DesignPrd { .. } => 2,
        FileKind::Decision => 3,
        FileKind::Request => 4,
    }
}
