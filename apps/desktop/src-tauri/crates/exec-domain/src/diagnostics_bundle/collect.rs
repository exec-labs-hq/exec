//! Collect a bounded snapshot from pinned regular files and sanitize complete records.

mod discovery;
mod records;

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::SystemTime;

use serde::Serialize;

const LOG_TAIL_BYTES: usize = 5 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: usize = 1024 * 1024;
const MAX_FILES: usize = 60;
const MAX_READ_BYTES: usize = 24_000_000;
const MAX_CRASH_REPORTS: usize = 5;

// Leaves room for compression overhead, ZIP headers and the generated manifest.
const MAX_REDACTED_BYTES: usize = 18_000_000;

#[derive(Debug, Clone, Default)]
pub struct Sources {
    pub log_dir: Option<PathBuf>,
    /// Folder with the crashes, runtime and events subdirectories.
    pub diagnostics_root: Option<PathBuf>,
    pub reports_dir: Option<PathBuf>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Entry {
    pub path: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Omissions {
    directory_scans_capped: usize,
    unreadable_sources: usize,
    unreadable_files: usize,
    file_budget: usize,
    read_budget: usize,
    output_budget: usize,
    partial_records: usize,
    oversized_records: usize,
    invalid_records: usize,
}

#[derive(Clone, Copy)]
enum Kind {
    Logs,
    Crashes,
    Runtime,
    Events,
    Reports,
}

impl Kind {
    fn accepts(self, name: &str) -> bool {
        match self {
            Self::Logs => owned_log(name),
            Self::Crashes | Self::Runtime => name.ends_with(".json"),
            Self::Events => name.starts_with("events-") && name.ends_with(".jsonl"),
            Self::Reports => os_report(name),
        }
    }

    fn is_jsonl(self) -> bool {
        matches!(self, Self::Logs | Self::Events)
    }

    fn archive_path(self, index: usize) -> String {
        let (folder, ext) = match self {
            Self::Logs => ("logs", "jsonl"),
            Self::Crashes => ("diagnostics/crashes", "json"),
            Self::Runtime => ("diagnostics/runtime", "json"),
            Self::Events => ("diagnostics/events", "jsonl"),
            Self::Reports => ("crash-reports", "json"),
        };
        format!("{folder}/{index:02}.{ext}")
    }
}

struct Candidate {
    file: File,
    name: String,
    modified: SystemTime,
    kind: Kind,
}

pub(super) fn collect(sources: &Sources) -> (Vec<Entry>, Omissions) {
    let mut omissions = Omissions::default();
    let mut candidates = Vec::new();
    for (path, kind, cap) in [
        (sources.log_dir.clone(), Kind::Logs, MAX_FILES),
        (
            sources.diagnostics_root.as_ref().map(|p| p.join("crashes")),
            Kind::Crashes,
            MAX_FILES,
        ),
        (
            sources.diagnostics_root.as_ref().map(|p| p.join("runtime")),
            Kind::Runtime,
            MAX_FILES,
        ),
        (
            sources.diagnostics_root.as_ref().map(|p| p.join("events")),
            Kind::Events,
            MAX_FILES,
        ),
        (
            sources.reports_dir.clone(),
            Kind::Reports,
            MAX_CRASH_REPORTS,
        ),
    ] {
        if let Some(path) = path {
            candidates.extend(discovery::scan(&path, kind, cap, &mut omissions));
        }
    }
    candidates.sort_by(|a, b| (b.modified, &b.name).cmp(&(a.modified, &a.name)));
    omissions.file_budget += candidates.len().saturating_sub(MAX_FILES);

    let mut entries = Vec::new();
    let mut read_left = MAX_READ_BYTES;
    let mut output_left = MAX_REDACTED_BYTES;
    for candidate in candidates.into_iter().take(MAX_FILES) {
        if read_left == 0 || output_left == 0 {
            omissions.file_budget += 1;
            continue;
        }
        let kind = candidate.kind;
        if let Some((text, truncated)) =
            read_candidate(candidate, &mut read_left, output_left, &mut omissions)
        {
            output_left -= text.len();
            entries.push(Entry {
                path: kind.archive_path(entries.len() + 1),
                text,
                truncated,
            });
        }
    }
    (entries, omissions)
}

fn read_candidate(
    mut candidate: Candidate,
    read_left: &mut usize,
    output_left: usize,
    omissions: &mut Omissions,
) -> Option<(String, bool)> {
    let len = match candidate.file.metadata() {
        Ok(metadata) => metadata.len(),
        Err(_) => {
            omissions.unreadable_files += 1;
            return None;
        }
    };
    let byte_cap = if candidate.kind.is_jsonl() {
        LOG_TAIL_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    };
    if !candidate.kind.is_jsonl() && len > byte_cap as u64 {
        omissions.oversized_records += 1;
        return None;
    }
    let bytes_to_read = len.min(byte_cap.min(*read_left) as u64);
    if len.min(byte_cap as u64) > bytes_to_read {
        omissions.read_budget += 1;
        if !candidate.kind.is_jsonl() {
            return None;
        }
    }
    *read_left -= bytes_to_read as usize;
    let mut raw = Vec::with_capacity(bytes_to_read as usize);
    if candidate
        .file
        .seek(SeekFrom::Start(len - bytes_to_read))
        .and_then(|_| candidate.file.take(bytes_to_read).read_to_end(&mut raw))
        .is_err()
        || raw.len() as u64 != bytes_to_read
    {
        omissions.unreadable_files += 1;
        return None;
    }
    let prefix_cut = len > bytes_to_read;
    let (text, record_cut) = if candidate.kind.is_jsonl() {
        records::sanitize_jsonl(&raw, prefix_cut, output_left, omissions)?
    } else {
        (
            records::sanitize_document(&raw, candidate.kind, output_left, omissions)?,
            false,
        )
    };
    Some((text, prefix_cut || record_cut))
}

fn owned_log(name: &str) -> bool {
    let Some((service, date)) = name
        .strip_prefix("exec-")
        .and_then(|name| name.strip_suffix(".log"))
        .and_then(|name| name.split_once('.'))
    else {
        return false;
    };
    matches!(
        service,
        "app" | "daemon" | "audiod" | "memoryd" | "harness-host" | "voice-input"
    ) && date.len() == 10
        && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok()
}

fn os_report(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(ext, "ips" | "crash")
        && ["Exec", "exec-mcp", "execd"].into_iter().any(|process| {
            stem == process
                || stem
                    .strip_prefix(process)
                    .and_then(|suffix| suffix.strip_prefix(['-', '_']))
                    .is_some_and(|suffix| suffix.as_bytes().first().is_some_and(u8::is_ascii_digit))
        })
}

#[cfg(test)]
#[path = "collect_tests.rs"]
mod tests;
