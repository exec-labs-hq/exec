//! Moving deltas between processes and across restarts through small files.
//!
//! A child process (a Node host, the audio engine) writes its deltas as one
//! complete file; the desktop shell reads and removes each file. A file appears
//! under its final name only when fully written, so the reader never sees a
//! partial one, and a crash on either side loses at most that file.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::fs_io::{sync_dir, write_private_atomic};
use crate::wire::{chunk_samples, Batch, VERSION};

/// The largest spool or pending file read back. Anything larger is discarded.
pub const SPOOL_MAX_BYTES: u64 = 64 * 1024;
/// Maximum retained `.json` spool files before oldest excess files are dropped.
pub const SPOOL_MAX_FILES: usize = 256;
/// Maximum retained `.json` spool bytes (`8 MiB`) before oldest excess files are dropped.
pub const SPOOL_TOTAL_MAX_BYTES: u64 = 8 * 1024 * 1024;

const TMP_STALE_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
const PENDING_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const EXTENSION: &str = "json";

/// Writes one complete spool file, atomically. `name` is a stable producer id
/// and a sequence number, for example `harness-host-4121-7`.
pub fn write_spool(directory: &Path, name: &str, batch: &Batch) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(batch).map_err(std::io::Error::other)?;
    write_private_atomic(&directory.join(format!("{name}.{EXTENSION}")), &bytes)
}

/// Reads and removes complete regular `.json` spool files in oldest-first order.
/// Orphaned `.tmp` files older than 24 hours are cleaned up. `.json` files are
/// never dropped by age; only excess oldest files above `SPOOL_MAX_FILES` or
/// `SPOOL_TOTAL_MAX_BYTES` are removed unread.
pub fn drain_spool(directory: &Path) -> Vec<Batch> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut json_files: Vec<(SystemTime, PathBuf, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        match path.extension().and_then(|e| e.to_str()) {
            Some("tmp") => {
                if is_older_than(&meta, TMP_STALE_AFTER) {
                    let _ = fs::remove_file(&path);
                }
            }
            Some(EXTENSION) => {
                let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
                json_files.push((mtime, path, meta.len()));
            }
            _ => {}
        }
    }
    json_files.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));

    let mut remaining_count = json_files.len();
    let mut remaining_bytes = json_files
        .iter()
        .map(|(_, _, len)| *len)
        .fold(0u64, u64::saturating_add);
    let mut batches = Vec::new();
    let mut removed_any = false;

    for (_, path, len) in json_files {
        if remaining_count > SPOOL_MAX_FILES || remaining_bytes > SPOOL_TOTAL_MAX_BYTES {
            let _ = fs::remove_file(&path);
            removed_any = true;
            remaining_count -= 1;
            remaining_bytes = remaining_bytes.saturating_sub(len);
            continue;
        }
        if let Some(batch) = read_regular_batch(&path, None) {
            batches.push(batch);
        }
        let _ = fs::remove_file(&path);
        removed_any = true;
    }
    if removed_any {
        sync_dir(directory);
    }
    batches
}

fn read_regular_batch(path: &Path, max_age: Option<Duration>) -> Option<Batch> {
    if !fs::symlink_metadata(path).ok()?.file_type().is_file() {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.file_type().is_file() || meta.len() > SPOOL_MAX_BYTES {
        return None;
    }
    if let Some(limit) = max_age {
        if is_older_than(&meta, limit) {
            return None;
        }
    }
    let mut bytes = Vec::new();
    file.take(SPOOL_MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > SPOOL_MAX_BYTES {
        return None;
    }
    let batch: Batch = serde_json::from_slice(&bytes).ok()?;
    (batch.version == VERSION).then_some(batch)
}

fn is_older_than(metadata: &fs::Metadata, limit: Duration) -> bool {
    metadata
        .modified()
        .ok()
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age > limit)
}

fn pending_parts(path: &Path) -> (&Path, &str) {
    let directory = path.parent().unwrap_or_else(|| Path::new("."));
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("pending");
    (directory, stem)
}

fn pending_chunk_index(file_name: &str, stem: &str) -> Option<usize> {
    if file_name == format!("{stem}.{EXTENSION}") {
        return Some(0);
    }
    let rest = file_name.strip_prefix(stem)?.strip_prefix('-')?;
    let digits = rest.strip_suffix(&format!(".{EXTENSION}"))?;
    let idx: usize = digits.parse().ok()?;
    (idx >= 1).then_some(idx)
}

/// Removes `pending.json`, any chunked `pending-<n>.json` siblings, and their `.tmp` files.
pub fn remove_pending(path: &Path) {
    let (directory, stem) = pending_parts(path);
    let _ = fs::remove_file(path);
    let _ = fs::remove_file(directory.join(format!("{stem}.tmp")));
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            let p = entry.path();
            let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let is_chunk_json = pending_chunk_index(name, stem).is_some();
            let is_chunk_tmp = name
                .strip_prefix(stem)
                .and_then(|r| r.strip_prefix('-'))
                .and_then(|r| r.strip_suffix(".tmp"))
                .is_some_and(|d| d.parse::<usize>().is_ok());
            if is_chunk_json || is_chunk_tmp {
                let _ = fs::remove_file(&p);
            }
        }
    }
    sync_dir(directory);
}

/// Saves unsent deltas across restarts, splitting into bounded chunks so a large
/// exit batch never exceeds `SPOOL_MAX_BYTES` or `MAX_BATCH_SAMPLES`.
pub fn save_pending(path: &Path, batch: &Batch) -> std::io::Result<()> {
    remove_pending(path);
    let (directory, stem) = pending_parts(path);
    let chunks = chunk_samples(&batch.samples);
    if chunks.is_empty() && !batch.samples.is_empty() {
        return Ok(());
    }
    if chunks.is_empty() {
        return write_spool(directory, stem, batch);
    }
    for (idx, chunk) in chunks.iter().enumerate() {
        let name = if idx == 0 {
            stem.to_owned()
        } else {
            format!("{stem}-{idx}")
        };
        write_spool(directory, &name, chunk)?;
    }
    Ok(())
}

/// Loads and removes saved pending chunks up to 30 days old. Missing, expired,
/// oversized, non-regular, or malformed files are discarded.
pub fn load_pending(path: &Path) -> Option<Batch> {
    let (directory, stem) = pending_parts(path);
    let mut indexed: Vec<(usize, PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            let p = entry.path();
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            if !meta.file_type().is_file() {
                continue;
            }
            let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if let Some(idx) = pending_chunk_index(name, stem) {
                indexed.push((idx, p));
            }
        }
    }
    if indexed.is_empty() {
        return None;
    }
    indexed.sort_by_key(|(idx, _)| *idx);

    let mut samples = Vec::new();
    let mut loaded_any = false;
    for (_, chunk_path) in indexed {
        if let Some(batch) = read_regular_batch(&chunk_path, Some(PENDING_MAX_AGE)) {
            loaded_any = true;
            samples.extend(batch.samples);
        }
        let _ = fs::remove_file(&chunk_path);
    }
    sync_dir(directory);
    loaded_any.then(|| Batch::new(samples))
}
