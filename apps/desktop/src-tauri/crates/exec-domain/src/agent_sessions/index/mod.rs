//! The global, incremental, stat-keyed provider index.
//!
//! ## Why the index is global and the view is per repository
//!
//! The naive design scans providers per repository. Switching repository then
//! re-walks every rollout Codex has ever written and re-reads a 64 KiB window
//! from each one, which is hundreds of megabytes of IO to paint a fifty-row
//! list. Worse, it repeats that every time a snapshot expires.
//!
//! So the index is one process-wide map from canonical session path to the
//! facts a row needs, keyed by the file's `(device, inode, size, mtime)`. A
//! refresh walks directory entries, `stat`s each one, and only opens the files
//! whose fingerprint changed. A warm refresh therefore costs one `readdir` per
//! root plus one `stat` per file, and a repository switch costs a filter over
//! memory. The per-repository snapshot is a projection of this index, not a
//! separate scan.
//!
//! ## Bounds
//!
//! Every budget lives in `types.rs`. Reaching one is not an error: it is
//! reported as `SourceLimited` so the surface can be honest that it is showing
//! part of a larger history, rather than silently truncating it.
//!
//! ## What is never done here
//!
//! No transcript is loaded whole, no file is opened for writing, no path
//! outside a compiled-in root is opened, no directory is followed beyond the
//! depth bound, and nothing about a file's contents is logged.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use super::integrations::{EnabledIntegration, SessionSourceKind};
use super::providers::{SessionHeader, SessionSourceAdapter};
use super::repository_match::{fingerprint_of, IdentityCache};
use super::types::{
    AgentSessionReason, FileFingerprint, RepositoryIdentity, MAX_CANDIDATES_PER_PROVIDER,
    MAX_DIRECTORY_ENTRIES, MAX_HEADER_BYTES, MAX_HEADER_RECORDS, MAX_INDEX_ENTRIES,
    MAX_ROOTS_PER_PROVIDER, MAX_SCAN_DEPTH,
};

/// What one indexed session file is known to contain.
mod admission;
mod antigravity;
mod opencode;
mod provider;
mod rows;
mod types;
mod walk;

#[allow(unused_imports)]
pub use types::{IndexEntry, ProviderOutcome, ProviderReport, SessionIndex};

use admission::has_usable_timestamp;
use admission::CandidateAdmission;
use types::{IndexState, RejectedEntry};
use walk::{is_admissible_root, WalkStop};

#[cfg(test)]
mod tests;
