//! Typed resumable cursor for incremental historical ingestion.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::contracts::{NormalizedTrajectory, SourceError};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct FileCheckpoint {
    pub byte_offset: u64,
    pub last_modified: i64,
    pub file_size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_fingerprint: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SourceCursor {
    /// Multi-file manifest tracking checkpoints for each discovered file.
    MultiFileManifest {
        checkpoints: BTreeMap<String, FileCheckpoint>,
        last_scanned_at: i64,
    },
    /// Reading appended JSONL by byte offset (legacy single-file cursor).
    JsonlOffset {
        file_path: String,
        byte_offset: u64,
        last_modified: i64,
    },
    /// SQLite incremental reading by primary key or high water mark.
    SqliteHighWater {
        table: String,
        last_id: i64,
        last_timestamp: i64,
    },
    /// Set of processed file paths with their hashes and mtimes.
    FileSet {
        last_scanned_at: i64,
        processed_files: Vec<ProcessedFileInfo>,
    },
    /// Token-based command cursor.
    CommandToken { token: String, updated_at: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessedFileInfo {
    pub path: String,
    pub mtime: i64,
    pub size_bytes: u64,
}

impl SourceCursor {
    pub fn get_file_offset(&self, path: &str) -> u64 {
        match self {
            Self::MultiFileManifest { checkpoints, .. } => {
                checkpoints.get(path).map(|cp| cp.byte_offset).unwrap_or(0)
            }
            Self::JsonlOffset {
                file_path,
                byte_offset,
                ..
            } if file_path == path => *byte_offset,
            _ => 0,
        }
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::MultiFileManifest { .. } => "multi_file_manifest",
            Self::JsonlOffset { .. } => "jsonl_offset",
            Self::SqliteHighWater { .. } => "sqlite_high_water",
            Self::FileSet { .. } => "file_set",
            Self::CommandToken { .. } => "command_token",
        }
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string(self)
    }

    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }
}

fn compute_header_fingerprint(path: &Path) -> Option<u64> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut buf = [0u8; 256];
    let n = file.read(&mut buf).ok()?;
    if n == 0 {
        return None;
    }
    let len = buf[..n]
        .iter()
        .position(|&b| b == b'\n')
        .map(|p| p + 1)
        .unwrap_or(n);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in &buf[..len] {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    Some(hash)
}

#[cfg(unix)]
fn get_file_id(meta: &std::fs::Metadata) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    Some(meta.ino())
}

#[cfg(not(unix))]
fn get_file_id(_meta: &std::fs::Metadata) -> Option<u64> {
    None
}

/// Scans a collection of session files incrementally against a durable multi-file manifest,
/// streaming each parsed trajectory to a callback without materializing the whole collection.
/// Cancellation is checked between session files.
pub fn scan_files_with_manifest_streaming<F, C>(
    files: Vec<PathBuf>,
    cursor: Option<&SourceCursor>,
    cancelled: &AtomicBool,
    mut parse_file: F,
    mut on_trajectory: C,
) -> Result<Option<SourceCursor>, SourceError>
where
    F: FnMut(&Path, u64) -> Result<(NormalizedTrajectory, u64), SourceError>,
    C: FnMut(NormalizedTrajectory) -> Result<(), SourceError>,
{
    let mut checkpoints = match cursor {
        Some(SourceCursor::MultiFileManifest { checkpoints, .. }) => checkpoints.clone(),
        _ => BTreeMap::new(),
    };

    for file in files {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }

        let path_str = file.to_string_lossy().to_string();
        let meta = std::fs::metadata(&file).ok();
        let current_size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let current_file_id = meta.as_ref().and_then(get_file_id);
        let current_header_fp = if current_size > 0 {
            compute_header_fingerprint(&file)
        } else {
            None
        };

        let prev_cp = cursor.and_then(|c| match c {
            SourceCursor::MultiFileManifest { checkpoints, .. } => checkpoints.get(&path_str),
            _ => None,
        });

        let is_shrunk = prev_cp
            .map(|p| current_size < p.file_size || p.byte_offset > current_size)
            .unwrap_or(false);

        let inode_changed = match (prev_cp.and_then(|p| p.file_id), current_file_id) {
            (Some(old_id), Some(new_id)) => old_id != new_id,
            _ => false,
        };

        let header_changed = match (
            prev_cp.and_then(|p| p.header_fingerprint),
            current_header_fp,
        ) {
            (Some(old_fp), Some(new_fp)) => old_fp != new_fp,
            _ => false,
        };

        let mtime_rewound = prev_cp.map(|p| mtime < p.last_modified).unwrap_or(false);

        let is_replaced_or_shrunk = is_shrunk || inode_changed || header_changed || mtime_rewound;

        let start_offset = if is_replaced_or_shrunk {
            0
        } else {
            prev_cp.map(|p| p.byte_offset).unwrap_or(0)
        };

        // If file is non-empty, unmodified, and already scanned to end, skip IO and parsing completely
        if !is_replaced_or_shrunk && current_size > 0 && start_offset >= current_size {
            checkpoints.insert(
                path_str,
                FileCheckpoint {
                    byte_offset: start_offset,
                    last_modified: mtime,
                    file_size: current_size,
                    file_id: current_file_id,
                    header_fingerprint: current_header_fp,
                },
            );
            continue;
        }

        let (traj, new_offset) = match parse_file(&file, start_offset) {
            Ok(parsed) => parsed,
            // One file over the size limit, or one that cannot be decoded, is not imported,
            // but it must not stop the sessions after it. Recording its size keeps later
            // scans from reading or decompressing it again unless the file changes.
            Err(SourceError::FileTooLarge(..) | SourceError::CorruptRecord(..)) => {
                tracing::warn!(target: "exec-agent-sources", kind = "transcript_skip", "skipping unreadable cursor transcript");
                checkpoints.insert(
                    path_str,
                    FileCheckpoint {
                        byte_offset: current_size,
                        last_modified: mtime,
                        file_size: current_size,
                        file_id: current_file_id,
                        header_fingerprint: current_header_fp,
                    },
                );
                continue;
            }
            Err(error) => return Err(error),
        };
        let has_events = !traj.events.is_empty();
        if has_events {
            on_trajectory(traj)?;
        }

        // If file is non-empty but yielded no events at all, do NOT advance byte_offset
        // to end-of-file. Keep it at start_offset so it can be retried if file is incomplete
        // or parser is enhanced.
        let committed_offset = if !has_events && current_size > 0 {
            start_offset
        } else {
            new_offset
        };

        checkpoints.insert(
            path_str,
            FileCheckpoint {
                byte_offset: committed_offset,
                last_modified: mtime,
                file_size: current_size.max(committed_offset),
                file_id: current_file_id,
                header_fingerprint: current_header_fp,
            },
        );
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    Ok(Some(SourceCursor::MultiFileManifest {
        checkpoints,
        last_scanned_at: now,
    }))
}

/// Scans a collection of session files incrementally against a durable multi-file manifest.
/// Files whose byte offset matches or exceeds the current file size on disk are skipped
/// entirely without reading or parsing, guaranteeing that subsequent scans read 0 bytes.
/// If a file was truncated, rotated, or replaced at the same path, its offset is safely reset to 0.
pub fn scan_files_with_manifest<F>(
    files: Vec<PathBuf>,
    cursor: Option<&SourceCursor>,
    parse_file: F,
) -> Result<(Vec<NormalizedTrajectory>, Option<SourceCursor>), SourceError>
where
    F: FnMut(&Path, u64) -> Result<(NormalizedTrajectory, u64), SourceError>,
{
    let cancelled = AtomicBool::new(false);
    let mut trajectories = Vec::new();
    let new_cursor =
        scan_files_with_manifest_streaming(files, cursor, &cancelled, parse_file, |traj| {
            trajectories.push(traj);
            Ok(())
        })?;
    Ok((trajectories, new_cursor))
}
