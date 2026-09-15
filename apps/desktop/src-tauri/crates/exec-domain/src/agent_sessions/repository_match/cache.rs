use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::super::types::{FileFingerprint, RepositoryIdentity, MAX_IDENTITY_ENTRIES};
use super::fingerprint;
use super::resolver::{git_entry_fingerprint, resolve_identity_detail};

/// Identity of one directory, plus every dependency of the derived answer.
#[derive(Debug, Clone, Copy)]
struct CachedIdentity {
    directory: FileFingerprint,
    git_entry: FileFingerprint,
    repository: Option<RepositoryIdentity>,
}

/// A long-lived, validated memo from working directories to repository identity.
pub struct IdentityCache {
    entries: Mutex<HashMap<PathBuf, CachedIdentity>>,
}

impl IdentityCache {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// Identity for one working directory, resolving and memoizing on a miss.
    ///
    /// Blocking. Callers are already on a worker.
    pub fn identity(&self, working_directory: &Path) -> Option<RepositoryIdentity> {
        if let Some(current) = fingerprint(working_directory) {
            let cached = self
                .entries
                .lock()
                .ok()
                .and_then(|entries| entries.get(working_directory).copied());
            if let Some(entry) = cached {
                let same_directory = entry.directory.device == current.device
                    && entry.directory.inode == current.inode;
                if same_directory
                    && git_entry_fingerprint(working_directory) == Some(entry.git_entry)
                {
                    return entry.repository;
                }
            }
            let detail = resolve_identity_detail(working_directory);
            let resolved = detail.map(|(identity, _, _)| identity);
            let git_entry = detail.map(|(_, fingerprint, _)| fingerprint);
            let cacheable = detail.is_some_and(|(_, _, cacheable)| cacheable);
            if let Ok(mut entries) = self.entries.lock() {
                if entries.len() >= MAX_IDENTITY_ENTRIES {
                    entries.clear();
                }
                if cacheable {
                    if let Some(git_entry) = git_entry {
                        entries.insert(
                            working_directory.to_path_buf(),
                            CachedIdentity {
                                directory: current,
                                git_entry,
                                repository: resolved,
                            },
                        );
                    }
                }
            }
            if resolved.is_some() {
                return resolved;
            }
        }

        None
    }
}

impl Default for IdentityCache {
    fn default() -> Self {
        Self::new()
    }
}
