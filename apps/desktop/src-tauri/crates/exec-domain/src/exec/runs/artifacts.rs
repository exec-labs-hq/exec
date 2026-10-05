//! Read-only, bounded Loop Run artifacts for trusted daemon callers.
//!
//! Callers provide a worktree that they have already authorized and an identity
//! resolved from the local Run record. This module never accepts a filesystem
//! path from a renderer or derives ownership from disk contents.

use std::fmt;
use std::io::{self, Read};
use std::path::Path;

use serde::Serialize;

use crate::loops::LoopSlug;

use super::base::RecordBase;
use super::report::{self, ReportRead};
use super::run_dir::MAX_RUN_FILE_BYTES;

mod cursor;
pub use cursor::{JournalCursor, JournalCursorError};

/// The maximum number of append-only journal entries returned in one page.
pub const MAX_JOURNAL_PAGE_ENTRIES: usize = 50;

const MAX_RUN_ID_BYTES: usize = 128;

/// A database-resolved Run identity allowed to select one artifact tree. A Loop
/// Run names its Loop; a standalone Run does not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunArtifactRef {
    loop_slug: Option<LoopSlug>,
    run_id: String,
}

impl RunArtifactRef {
    pub fn new(
        loop_slug: LoopSlug,
        run_id: impl Into<String>,
    ) -> Result<Self, ArtifactIdentityError> {
        Self::checked(Some(loop_slug), run_id.into())
    }

    /// A Run that belongs to no Loop.
    pub fn standalone(run_id: impl Into<String>) -> Result<Self, ArtifactIdentityError> {
        Self::checked(None, run_id.into())
    }

    fn checked(loop_slug: Option<LoopSlug>, run_id: String) -> Result<Self, ArtifactIdentityError> {
        if !valid_run_id(&run_id) {
            return Err(ArtifactIdentityError::InvalidRunId);
        }
        Ok(Self { loop_slug, run_id })
    }

    pub fn loop_slug(&self) -> Option<&LoopSlug> {
        self.loop_slug.as_ref()
    }

    fn base(&self) -> RecordBase<'_> {
        self.loop_slug
            .as_ref()
            .map_or(RecordBase::Standalone, |slug| {
                RecordBase::Loop(slug.as_str())
            })
    }

    pub fn run_id(&self) -> &str {
        &self.run_id
    }
}

/// Why a Run identity cannot address an artifact directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactIdentityError {
    InvalidRunId,
}

impl fmt::Display for ArtifactIdentityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Run id is not a safe artifact directory name")
    }
}

impl std::error::Error for ArtifactIdentityError {}

/// One append-only journal record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub sequence: u32,
    pub kind: String,
    pub body: String,
}

/// A bounded chronological journal page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalPage {
    pub entries: Vec<JournalEntry>,
    pub next: Option<JournalCursor>,
}

/// The observable state of a Run report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RunReport {
    Available { contents: String },
    NotWritten,
    TooLarge,
}

/// Read a journal page after the supplied opaque cursor.
///
/// The page is limited to 50 files, and every individual record is limited to
/// the same 64 KiB bound enforced by the append-only writer.
pub fn read_journal_page(
    worktree: &Path,
    run: &RunArtifactRef,
    after: Option<&JournalCursor>,
) -> io::Result<JournalPage> {
    let Some(journal) = journal_directory(worktree, run)? else {
        return Ok(JournalPage {
            entries: Vec::new(),
            next: None,
        });
    };
    let mut entries: Vec<_> = journal
        .entries()?
        .into_iter()
        .filter_map(|name| parse_journal_name(&name))
        .collect();
    entries.sort_by(|left, right| left.key().cmp(&right.key()));

    let after = after.map(JournalCursor::key);
    let selected: Vec<_> = entries
        .into_iter()
        .filter(|entry| after.as_ref().is_none_or(|cursor| entry.key() > *cursor))
        .take(MAX_JOURNAL_PAGE_ENTRIES + 1)
        .collect();
    let has_more = selected.len() > MAX_JOURNAL_PAGE_ENTRIES;
    let selected = selected
        .into_iter()
        .take(MAX_JOURNAL_PAGE_ENTRIES)
        .collect::<Vec<_>>();
    let next = has_more.then(|| selected.last().expect("page is populated").cursor());
    let entries = selected
        .into_iter()
        .map(|entry| entry.read(&journal))
        .collect::<io::Result<_>>()?;
    Ok(JournalPage { entries, next })
}

/// Read a Run report without letting absence or a retained oversized report
/// become an ambiguous I/O failure for daemon callers.
pub fn read_run_report(worktree: &Path, run: &RunArtifactRef) -> io::Result<RunReport> {
    let relative = run.base().report_relative_path(&run.run_id);
    match report::read_state(worktree, &relative)? {
        ReportRead::Available(contents) => Ok(RunReport::Available { contents }),
        ReportRead::NotWritten => Ok(RunReport::NotWritten),
        ReportRead::TooLarge => Ok(RunReport::TooLarge),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct JournalName {
    sequence: u32,
    kind: String,
    entry_name: String,
}

impl JournalName {
    fn key(&self) -> (u32, &str) {
        (self.sequence, &self.entry_name)
    }

    fn cursor(&self) -> JournalCursor {
        JournalCursor {
            sequence: self.sequence,
            entry_name: self.entry_name.clone(),
        }
    }

    fn read(&self, directory: &report::safe_fs::Dir) -> io::Result<JournalEntry> {
        let file = directory.open_file(&self.entry_name)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > MAX_RUN_FILE_BYTES as u64 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "journal entry is not a bounded regular file",
            ));
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(MAX_RUN_FILE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > MAX_RUN_FILE_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "journal entry exceeds its bound",
            ));
        }
        let body = String::from_utf8(bytes)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "journal entry is not text"))?;
        Ok(JournalEntry {
            sequence: self.sequence,
            kind: self.kind.clone(),
            body,
        })
    }
}

fn journal_directory(
    worktree: &Path,
    run: &RunArtifactRef,
) -> io::Result<Option<report::safe_fs::Dir>> {
    let mut directory = report::safe_fs::Dir::open(worktree)?;
    for component in run.base().child_components(&run.run_id, "journal") {
        directory = match directory.child(&component, false) {
            Ok(directory) => directory,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
    }
    Ok(Some(directory))
}

fn parse_journal_name(name: &str) -> Option<JournalName> {
    let (sequence, remainder) = name.split_once('_')?;
    let kind = remainder.strip_suffix(".md")?;
    if sequence.len() < 4
        || !sequence.bytes().all(|byte| byte.is_ascii_digit())
        || kind.is_empty()
        || !kind
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    let sequence = sequence
        .parse()
        .ok()
        .filter(|sequence: &u32| *sequence > 0)?;
    Some(JournalName {
        sequence,
        kind: kind.to_owned(),
        entry_name: name.to_owned(),
    })
}

fn valid_run_id(run_id: &str) -> bool {
    !run_id.is_empty()
        && run_id.len() <= MAX_RUN_ID_BYTES
        && run_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

#[cfg(test)]
mod tests;
