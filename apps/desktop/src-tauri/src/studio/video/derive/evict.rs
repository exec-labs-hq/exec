//! Byte-capped cache eviction for derived media assets (never evicts referenced hashes).
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::store::is_known_derived_file;
use crate::studio::checked_file::DirectoryChain;
use crate::studio::file_io;
use crate::studio::manifest::sha1_hex;
pub const DEFAULT_CACHE_CAP_MB: u64 = 2_048;
pub const DEFAULT_CACHE_CAP_BYTES: u64 = DEFAULT_CACHE_CAP_MB * 1024 * 1024;
pub const MIN_CACHE_CAP_MB: u64 = 64;
pub const MAX_CACHE_CAP_MB: u64 = 65_536;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EvictReport {
    pub removed_files: usize,
    pub removed_bytes: u64,
    pub remaining_bytes: u64,
}

pub fn cache_cap_from_mb(setting_mb: Option<u64>) -> u64 {
    let mb = setting_mb
        .unwrap_or(DEFAULT_CACHE_CAP_MB)
        .clamp(MIN_CACHE_CAP_MB, MAX_CACHE_CAP_MB);
    mb * 1024 * 1024
}

struct DiskEntry {
    hash: String,
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
}

pub fn evict_to_cap(
    derived_root: &Path,
    cap_bytes: u64,
    referenced_hashes: &HashSet<String>,
) -> io::Result<EvictReport> {
    match derived_root.symlink_metadata() {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(EvictReport::default()),
        Err(err) => return Err(err),
        Ok(_) => {}
    }
    file_io::directory(derived_root, false)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid derived root"))?;
    let root_chain = DirectoryChain::capture(derived_root)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid derived root chain"))?;
    let mut entries = Vec::new();
    let mut total_bytes: u64 = 0;

    for dir_entry in fs::read_dir(derived_root)? {
        let Ok(dir_entry) = dir_entry else {
            continue;
        };
        let file_name = dir_entry.file_name();
        let Some(hash_str) = file_name.to_str().filter(|name| sha1_hex(name)) else {
            continue;
        };
        let hash_path = dir_entry.path();
        if file_io::directory(&hash_path, false).is_err() {
            continue;
        }
        let hash = hash_str.to_owned();
        let Ok(files) = fs::read_dir(&hash_path) else {
            continue;
        };
        for file_entry in files.filter_map(Result::ok) {
            let name_os = file_entry.file_name();
            let Some(name) = name_os.to_str() else {
                continue;
            };
            if !is_known_derived_file(name) {
                continue;
            }
            let path = file_entry.path();
            let Ok(meta) = path.symlink_metadata() else {
                continue;
            };
            if !meta.is_file() || meta.file_type().is_symlink() {
                continue;
            }
            let bytes = meta.len();
            let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total_bytes = total_bytes.saturating_add(bytes);
            entries.push(DiskEntry {
                hash: hash.clone(),
                path,
                bytes,
                modified,
            });
        }
    }
    if total_bytes <= cap_bytes {
        return Ok(EvictReport {
            removed_files: 0,
            removed_bytes: 0,
            remaining_bytes: total_bytes,
        });
    }

    entries.sort_by(|a, b| {
        a.modified
            .cmp(&b.modified)
            .then_with(|| a.path.cmp(&b.path))
    });
    let mut removed_files = 0usize;
    let mut removed_bytes = 0u64;
    let mut touched_dirs = HashSet::new();

    for entry in entries {
        if total_bytes <= cap_bytes {
            break;
        }
        if referenced_hashes.contains(&entry.hash) {
            continue;
        }
        if root_chain.verify().is_err() {
            break;
        }
        let Some(parent) = entry.path.parent() else {
            continue;
        };
        if file_io::directory(parent, false).is_err() {
            continue;
        }
        let is_safe_file = entry
            .path
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file() && !meta.file_type().is_symlink());
        if !is_safe_file {
            continue;
        }
        if fs::remove_file(&entry.path).is_ok() {
            total_bytes = total_bytes.saturating_sub(entry.bytes);
            removed_files += 1;
            removed_bytes = removed_bytes.saturating_add(entry.bytes);
            touched_dirs.insert(parent.to_path_buf());
        }
    }

    for dir in touched_dirs {
        if file_io::directory(&dir, false).is_ok() {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(EvictReport {
        removed_files,
        removed_bytes,
        remaining_bytes: total_bytes,
    })
}

#[derive(Clone, Debug)]
struct LedgerEntry {
    hash: String,
    bytes: u64,
    seq: u64,
}

#[derive(Debug)]
pub struct DeriveCacheLedger {
    cap_bytes: u64,
    total_bytes: u64,
    next_seq: u64,
    entries: HashMap<String, LedgerEntry>,
}

impl DeriveCacheLedger {
    pub fn new(cap_bytes: u64) -> Self {
        Self {
            cap_bytes,
            total_bytes: 0,
            next_seq: 0,
            entries: HashMap::new(),
        }
    }

    pub fn cap_bytes(&self) -> u64 {
        self.cap_bytes
    }

    pub fn total_bytes(&self) -> u64 {
        self.total_bytes
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn contains(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    /// Inserts or overwrites `key`, subtracting any replaced key's bytes first, then evicts the
    /// oldest unreferenced entries until `total_bytes <= cap_bytes`.
    pub fn record(
        &mut self,
        key: String,
        hash: String,
        bytes: u64,
        referenced: &HashSet<String>,
    ) -> Vec<String> {
        if let Some(previous) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(previous.bytes);
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.entries.insert(key, LedgerEntry { hash, bytes, seq });
        self.total_bytes = self.total_bytes.saturating_add(bytes);

        let mut evicted = Vec::new();
        while self.total_bytes > self.cap_bytes {
            let oldest = self
                .entries
                .iter()
                .filter(|(_, entry)| !referenced.contains(&entry.hash))
                .min_by_key(|(_, entry)| entry.seq)
                .map(|(k, _)| k.clone());
            let Some(victim) = oldest else {
                break;
            };
            if let Some(removed) = self.entries.remove(&victim) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
                evicted.push(victim);
            }
        }
        evicted
    }
}
