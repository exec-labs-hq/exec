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
#[derive(Debug, Clone)]
pub struct IndexEntry {
    pub provider_id: &'static str,
    pub path: PathBuf,
    pub fingerprint: FileFingerprint,
    /// The session id declared by the vendor's transcript.
    pub provider_session_id: String,
    /// The opaque resume key stored by Exec for this provider.
    ///
    /// This is normally the provider session id. Pi is intentionally different:
    /// its documented resume API requires the scanner-owned session-file path.
    pub resume_locator: String,
    pub recorded_cwd: PathBuf,
    pub repository: Option<RepositoryIdentity>,
    pub title: Option<String>,
    pub updated_at: i64,
}

/// A file that was examined and cannot become a row.
///
/// Remembering the failure matters as much as remembering success: without it,
/// a directory full of unreadable files is re-opened on every refresh forever.
///
/// The provider is part of the entry because pruning is per provider. Without
/// it, refreshing one provider dropped every other provider's rejections and
/// made them all reopen their unreadable files on the next pass.
#[derive(Debug, Clone, Copy)]
struct RejectedEntry {
    provider_id: &'static str,
    fingerprint: FileFingerprint,
}

/// How completely one provider was enumerated.
///
/// The distinction between `Complete` and `Partial` is not cosmetic: only a
/// complete enumeration is evidence that a file which is *not* present in the
/// walk has actually been deleted. Pruning on partial evidence deletes rows for
/// sessions that still exist, which is how a permissions hiccup on one
/// subdirectory silently erased a person's history from the list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderOutcome {
    /// Every directory under every root was read.
    Complete,
    /// At least one directory could not be read. Rows are usable; absence
    /// proves nothing.
    Partial,
    /// A bound stopped the walk. Rows are correct but incomplete.
    Limited,
    /// The provider has no roots on this machine. The normal state for a coding
    /// agent nobody installed, and never an error.
    Absent,
    /// The provider's roots exist but could not be read at all.
    Failed(AgentSessionReason),
}

impl ProviderOutcome {
    /// Whether this enumeration may be used to delete indexed rows.
    fn proves_absence(self) -> bool {
        matches!(self, Self::Complete | Self::Absent)
    }
}

#[derive(Debug, Clone)]
pub struct ProviderReport {
    pub provider_id: &'static str,
    pub outcome: ProviderOutcome,
    pub examined: usize,
    /// Candidates decoded during this refresh. Cached facts deliberately do
    /// not increase this count, which makes it a cheap warm-refresh invariant.
    pub parsed: usize,
    /// Records that satisfied the source contract and became index evidence.
    /// This includes an unchanged cached fact that was observed again during
    /// the current enumeration.
    pub admitted: usize,
    /// Recognized records that failed validation and were deliberately omitted.
    pub omitted: usize,
}

#[derive(Debug, Default)]
struct IndexState {
    usable: HashMap<PathBuf, IndexEntry>,
    rejected: HashMap<PathBuf, RejectedEntry>,
    /// OpenCode sessions, keyed by their `ses_...` id. They share one live
    /// database file, so they cannot be keyed by path like file transcripts.
    opencode: HashMap<String, IndexEntry>,
    /// Antigravity sessions, keyed by their conversation UUID.
    antigravity: HashMap<String, IndexEntry>,
}

pub struct SessionIndex {
    state: Mutex<IndexState>,
    identities: IdentityCache,
}

impl SessionIndex {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(IndexState::default()),
            identities: IdentityCache::new(),
        }
    }

    /// Bring one provider's portion of the index up to date.
    ///
    /// **Blocking.** Runs only on a worker thread, never on the UI main thread
    /// and never inside an OS-owned callback.
    pub fn refresh_provider(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        home: &Path,
        deadline: Instant,
    ) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: adapter.provider_id(),
            outcome: ProviderOutcome::Complete,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        };

        let roots: Vec<PathBuf> = adapter
            .roots(home)
            .into_iter()
            .take(MAX_ROOTS_PER_PROVIDER)
            .filter(|root| is_admissible_root(root))
            .collect();

        let mut any_root_present = false;
        let mut seen: Vec<PathBuf> = Vec::new();
        let mut unreadable_directories = false;
        let mut stop = None;

        for root in &roots {
            match std::fs::metadata(root) {
                Ok(metadata) if metadata.is_dir() => any_root_present = true,
                Ok(_) => continue,
                Err(error) => {
                    if error.kind() == std::io::ErrorKind::PermissionDenied {
                        report.outcome =
                            ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                        return report;
                    }
                    continue;
                }
            }
            let walked = self.walk(adapter, root, deadline, &mut report, &mut seen);
            unreadable_directories |= walked.saw_unreadable_directory;
            match walked.stop {
                WalkStop::Complete => {}
                WalkStop::Limit | WalkStop::Deadline => {
                    stop = Some(walked.stop);
                    break;
                }
            }
        }

        report.outcome = if !any_root_present {
            // Every root is gone: the agent was uninstalled, or the home
            // directory moved. That is complete evidence that this provider has
            // no sessions, so its rows must go. Returning early without pruning
            // left them listed forever, offering a Resume that could only fail.
            ProviderOutcome::Absent
        } else if stop == Some(WalkStop::Deadline) {
            // A deadline differs from a fixed enumeration cap. The existing
            // indexed facts remain available, but the coverage row must say
            // that this refresh did not finish in time rather than implying a
            // known finite subset was intentionally selected.
            ProviderOutcome::Failed(AgentSessionReason::TimedOut)
        } else if stop == Some(WalkStop::Limit) {
            ProviderOutcome::Limited
        } else if unreadable_directories {
            ProviderOutcome::Partial
        } else {
            ProviderOutcome::Complete
        };

        // Files this provider no longer has are dropped from the index, so a
        // deleted session disappears after a refresh without a reconciliation
        // job. Only an enumeration that actually saw everything may prune:
        // absence is evidence of deletion only when the walk was complete.
        if report.outcome.proves_absence() {
            self.prune(adapter.provider_id(), &seen);
        }
        report
    }

    /// Refresh one reviewed source selected by the resolved Settings scope.
    ///
    /// Unsupported integrations intentionally return no report here. The
    /// coordinator still creates their coverage entry from `EnabledIntegration`
    /// without opening a guessed path or invoking a generic parser.
    pub fn refresh_integration(
        &self,
        integration: &EnabledIntegration,
        home: &Path,
        deadline: Instant,
    ) -> Option<ProviderReport> {
        match integration.session_source {
            SessionSourceKind::Transcript(provider_id) => super::providers::adapter(provider_id)
                .map(|adapter| self.refresh_provider(adapter, home, deadline)),
            SessionSourceKind::OpenCodeDatabase => Some(self.refresh_opencode(home, deadline)),
            SessionSourceKind::AntigravitySummaryDatabase => {
                Some(self.refresh_antigravity(home, deadline))
            }
            SessionSourceKind::Unsupported => None,
        }
    }

    /// Every usable entry whose repository identity matches, from file
    /// transcripts, OpenCode, and Antigravity databases alike.
    pub fn rows_for(&self, repository: RepositoryIdentity) -> Vec<IndexEntry> {
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        for entry in state.usable.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.opencode.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.antigravity.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        state
            .usable
            .values()
            .chain(state.opencode.values())
            .chain(state.antigravity.values())
            .filter(|entry| entry.repository == Some(repository))
            .cloned()
            .collect()
    }

    /// Every session currently indexed across all providers and all repositories.
    pub fn rows_all(&self) -> Vec<IndexEntry> {
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        for entry in state.usable.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.opencode.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        for entry in state.antigravity.values_mut() {
            if entry.repository.is_none() {
                entry.repository = self.identities.identity(&entry.recorded_cwd);
            }
        }
        state
            .usable
            .values()
            .chain(state.opencode.values())
            .chain(state.antigravity.values())
            .filter(|entry| entry.repository.is_some())
            .cloned()
            .collect()
    }

    /// Bring the OpenCode portion of the index up to date.
    ///
    /// **Blocking.** The database is opened read-only with a short busy
    /// timeout; a missing database is `Absent` (never an error), a locked or
    /// unreadable one is a scoped failure, and only a complete read prunes
    /// sessions OpenCode no longer has.
    pub fn refresh_opencode(&self, home: &Path, deadline: Instant) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: super::providers::opencode::OPENCODE_PROVIDER_ID,
            outcome: ProviderOutcome::Complete,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        };
        if Instant::now() >= deadline {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
            return report;
        }
        let read = match super::providers::opencode::list_sessions(home, deadline) {
            Ok(read) => read,
            Err(super::providers::opencode::OpenCodeReadError::Missing) => {
                report.outcome = ProviderOutcome::Absent;
                self.prune_opencode(&[]);
                return report;
            }
            Err(super::providers::opencode::OpenCodeReadError::PermissionDenied) => {
                report.outcome =
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                return report;
            }
            Err(super::providers::opencode::OpenCodeReadError::IncompatibleSchema) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged);
                return report;
            }
            Err(super::providers::opencode::OpenCodeReadError::TimedOut) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                return report;
            }
            Err(super::providers::opencode::OpenCodeReadError::Unavailable) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceUnavailable);
                return report;
            }
        };
        report.examined = read.examined;
        report.parsed = read.examined;
        report.omitted = read.omitted;
        if read.limited {
            report.outcome = ProviderOutcome::Limited;
        }
        let mut seen: Vec<String> = Vec::new();
        let Ok(mut state) = self.state.lock() else {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::Internal);
            return report;
        };
        for fact in read.facts {
            if Instant::now() >= deadline {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                break;
            }
            let repository = self.identities.identity(&fact.directory);
            if !has_usable_timestamp(fact.updated_at) {
                report.omitted += 1;
                continue;
            }
            report.admitted += 1;
            seen.push(fact.session_id.clone());
            state.opencode.insert(
                fact.session_id.clone(),
                IndexEntry {
                    provider_id: super::providers::opencode::OPENCODE_PROVIDER_ID,
                    path: super::providers::opencode::db_path(home),
                    fingerprint: FileFingerprint {
                        device: 0,
                        inode: 0,
                        size: 0,
                        modified_ms: 0,
                    },
                    provider_session_id: fact.session_id.clone(),
                    resume_locator: fact.session_id.clone(),
                    recorded_cwd: fact.directory,
                    repository,
                    title: fact.title,
                    updated_at: fact.updated_at,
                },
            );
            if state.opencode.len() >= MAX_INDEX_ENTRIES {
                report.outcome = ProviderOutcome::Limited;
                break;
            }
        }
        drop(state);
        if report.outcome == ProviderOutcome::Complete {
            self.prune_opencode(&seen);
        }
        report
    }

    fn prune_opencode(&self, seen: &[String]) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&String> = seen.iter().collect();
        state
            .opencode
            .retain(|session_id, _| seen.contains(session_id));
    }

    /// Bring the Antigravity portion of the index up to date.
    pub fn refresh_antigravity(&self, home: &Path, deadline: Instant) -> ProviderReport {
        let mut report = ProviderReport {
            provider_id: super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID,
            outcome: ProviderOutcome::Complete,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        };
        if Instant::now() >= deadline {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
            return report;
        }
        let read = match super::providers::antigravity::list_sessions(home, deadline) {
            Ok(read) => read,
            Err(super::providers::antigravity::AntigravityReadError::Missing) => {
                report.outcome = ProviderOutcome::Absent;
                self.prune_antigravity(&[]);
                return report;
            }
            Err(super::providers::antigravity::AntigravityReadError::PermissionDenied) => {
                report.outcome =
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied);
                return report;
            }
            Err(super::providers::antigravity::AntigravityReadError::IncompatibleSchema) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged);
                return report;
            }
            Err(super::providers::antigravity::AntigravityReadError::TimedOut) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                return report;
            }
            Err(super::providers::antigravity::AntigravityReadError::Unavailable) => {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::SourceUnavailable);
                return report;
            }
        };
        report.examined = read.examined;
        report.parsed = read.examined;
        report.omitted = read.omitted;
        if read.limited {
            report.outcome = ProviderOutcome::Limited;
        }
        let mut seen: Vec<String> = Vec::new();
        let Ok(mut state) = self.state.lock() else {
            report.outcome = ProviderOutcome::Failed(AgentSessionReason::Internal);
            return report;
        };
        for fact in read.facts {
            if Instant::now() >= deadline {
                report.outcome = ProviderOutcome::Failed(AgentSessionReason::TimedOut);
                break;
            }
            let repository = self.identities.identity(&fact.directory);
            report.admitted += 1;
            seen.push(fact.session_id.clone());
            state.antigravity.insert(
                fact.session_id.clone(),
                IndexEntry {
                    provider_id: super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID,
                    path: super::providers::antigravity::db_path(home),
                    fingerprint: FileFingerprint {
                        device: 0,
                        inode: 0,
                        size: 0,
                        modified_ms: 0,
                    },
                    provider_session_id: fact.session_id.clone(),
                    resume_locator: fact.session_id.clone(),
                    recorded_cwd: fact.directory,
                    repository,
                    title: fact.title,
                    updated_at: fact.updated_at,
                },
            );
            if state.antigravity.len() >= MAX_INDEX_ENTRIES {
                report.outcome = ProviderOutcome::Limited;
                break;
            }
        }
        drop(state);
        if report.outcome == ProviderOutcome::Complete {
            self.prune_antigravity(&seen);
        }
        report
    }

    fn prune_antigravity(&self, seen: &[String]) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&String> = seen.iter().collect();
        state
            .antigravity
            .retain(|session_id, _| seen.contains(session_id));
    }

    /// The indexed facts for one path, if it is still indexed.
    #[cfg(test)]
    pub fn entry(&self, path: &Path) -> Option<IndexEntry> {
        self.state.lock().ok()?.usable.get(path).cloned()
    }

    fn walk(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        root: &Path,
        deadline: Instant,
        report: &mut ProviderReport,
        seen: &mut Vec<PathBuf>,
    ) -> WalkResult {
        // An explicit stack rather than recursion: the depth bound is then a
        // property of the data structure instead of a property of the call
        // stack, and a symlink loop cannot turn into a stack overflow.
        let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
        let mut saw_unreadable_directory = false;

        while let Some((directory, depth)) = stack.pop() {
            if Instant::now() >= deadline {
                return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
            }
            let Ok(entries) = std::fs::read_dir(&directory) else {
                // One unreadable subdirectory is not a provider failure: the
                // rest of the provider's history is still worth showing. It
                // does mean this enumeration cannot be used as evidence that
                // anything was deleted.
                saw_unreadable_directory = true;
                continue;
            };
            // `read_dir` order is unspecified. Walking it as supplied made a
            // short, bounded scan spend its time on arbitrary old Codex
            // rollouts while newer, date-named directories waited behind
            // them. Keep the collection bounded, then visit lexically newer
            // files and directories first. Provider files whose names are not
            // chronological still receive a stable, fair order.
            let mut directories = Vec::new();
            let mut files = Vec::new();
            for entry in entries.flatten() {
                if Instant::now() >= deadline {
                    return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
                }
                if directories.len() + files.len() >= MAX_DIRECTORY_ENTRIES {
                    return WalkResult::stopped(WalkStop::Limit, saw_unreadable_directory);
                }
                // `file_type` on the entry does not follow symlinks, so a link
                // pointing outside the root is skipped rather than walked into.
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if file_type.is_dir() {
                    directories.push(path);
                    continue;
                }
                if file_type.is_file() {
                    files.push(path);
                }
            }

            // The stack is last-in-first-out, so ascending insertion visits
            // the lexically newest child directory next. Files are processed
            // directly and therefore sort in the opposite direction.
            order_children(&mut directories, &mut files);
            if depth < MAX_SCAN_DEPTH {
                for directory in directories {
                    stack.push((directory, depth + 1));
                }
            }
            for path in files {
                if report.examined >= MAX_CANDIDATES_PER_PROVIDER {
                    return WalkResult::stopped(WalkStop::Limit, saw_unreadable_directory);
                }
                if Instant::now() >= deadline {
                    return WalkResult::stopped(WalkStop::Deadline, saw_unreadable_directory);
                }
                let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                    continue;
                };
                if !adapter.is_candidate(name) {
                    continue;
                }
                report.examined += 1;
                match self.absorb_candidate(adapter, &path, report) {
                    CandidateAdmission::Admitted => {
                        report.admitted += 1;
                        seen.push(path);
                    }
                    CandidateAdmission::Omitted => {
                        report.omitted += 1;
                        seen.push(path);
                    }
                    CandidateAdmission::Unaccounted => {}
                }
            }
        }
        WalkResult::stopped(WalkStop::Complete, saw_unreadable_directory)
    }

    /// Index one candidate, reading it only when its fingerprint changed.
    ///
    /// Returns the source admission result so coverage can distinguish a valid
    /// session from a file that was intentionally omitted.
    fn absorb_candidate(
        &self,
        adapter: &'static dyn SessionSourceAdapter,
        path: &Path,
        report: &mut ProviderReport,
    ) -> CandidateAdmission {
        let Ok(metadata) = std::fs::metadata(path) else {
            return CandidateAdmission::Unaccounted;
        };
        let Some(fingerprint) = fingerprint_of(&metadata) else {
            return CandidateAdmission::Unaccounted;
        };

        if let Ok(state) = self.state.lock() {
            if let Some(existing) = state.usable.get(path) {
                if existing.fingerprint == fingerprint {
                    return CandidateAdmission::Admitted;
                }
            }
            if let Some(rejected) = state.rejected.get(path) {
                if rejected.fingerprint == fingerprint {
                    return CandidateAdmission::Omitted;
                }
            }
        }

        report.parsed += 1;
        let header = read_header(adapter, path);
        let entry = header.and_then(|header| {
            // Resolved before the header is taken apart, since it reads two of
            // the fields that are about to move out.
            let title = header.best_title().map(str::to_string);
            // A file with no title and no first prompt, whose whole content fit
            // inside the header read window, has no conversation in it - typically
            // a session created but never sent to, which the vendor leaves as a
            // single session_meta record (18 KB once base instructions are
            // embedded). Listing those fills the rail with empty rows titled by
            // colliding short ids that open to an empty pane. A file larger than
            // the window may still have its first prompt beyond it (Codex replays
            // AGENTS.md ahead of the person), so those stay admitted with a
            // fallback title.
            if title.is_none() && fingerprint.size <= MAX_HEADER_BYTES {
                return None;
            }
            let provider_session_id = header.provider_session_id?;
            let resume_locator = adapter.resume_locator(path, &provider_session_id)?;
            let recorded_cwd = header.recorded_cwd?;
            let updated_at = fingerprint.modified_ms.div_euclid(1_000);
            if !has_usable_timestamp(updated_at) {
                return None;
            }
            // Identity is resolved here, once per unique working directory
            // across the whole process, rather than once per session.
            let repository = self.identities.identity(&recorded_cwd);
            Some(IndexEntry {
                provider_id: adapter.provider_id(),
                path: path.to_path_buf(),
                fingerprint,
                provider_session_id,
                resume_locator,
                recorded_cwd,
                repository,
                title,
                updated_at,
            })
        });

        let Ok(mut state) = self.state.lock() else {
            return CandidateAdmission::Unaccounted;
        };
        match entry {
            Some(entry) => {
                state.rejected.remove(path);
                if state.usable.len() >= MAX_INDEX_ENTRIES {
                    evict_oldest(&mut state.usable);
                }
                state.usable.insert(path.to_path_buf(), entry);
                CandidateAdmission::Admitted
            }
            None => {
                state.usable.remove(path);
                if state.rejected.len() >= MAX_INDEX_ENTRIES {
                    state.rejected.clear();
                }
                state.rejected.insert(
                    path.to_path_buf(),
                    RejectedEntry {
                        provider_id: adapter.provider_id(),
                        fingerprint,
                    },
                );
                CandidateAdmission::Omitted
            }
        }
    }

    fn prune(&self, provider_id: &'static str, seen: &[PathBuf]) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let seen: std::collections::HashSet<&PathBuf> = seen.iter().collect();
        state
            .usable
            .retain(|path, entry| entry.provider_id != provider_id || seen.contains(path));
        state
            .rejected
            .retain(|path, entry| entry.provider_id != provider_id || seen.contains(path));
    }
}

/// Arrange children for a last-in-first-out directory stack.
///
/// Directories are pushed in ascending order so the newest lexical directory
/// is popped first. Files are handled immediately, so their order is directly
/// descending. Date-shaped provider trees such as Codex's `YYYY/MM/DD` layout
/// and timestamped rollout names therefore reach current work first.
fn order_children(directories: &mut [PathBuf], files: &mut [PathBuf]) {
    directories.sort();
    files.sort_by(|left, right| right.cmp(left));
}

/// Result of accounting for a source candidate during an indexed refresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CandidateAdmission {
    Admitted,
    Omitted,
    Unaccounted,
}

/// Reject timestamp sentinels and implausible future values before they can
/// affect ordering or a renderer date group.
fn has_usable_timestamp(timestamp: i64) -> bool {
    // These are historical activity records, not scheduled work. A timestamp
    // in the future has no defensible date group and must never be allowed to
    // make a provider look active today.
    let latest = chrono::Utc::now().timestamp();
    (946_684_800..=latest).contains(&timestamp)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WalkStop {
    Complete,
    Limit,
    Deadline,
}

/// What one root's walk did, and whether it saw everything.
#[derive(Debug, Clone, Copy)]
struct WalkResult {
    stop: WalkStop,
    saw_unreadable_directory: bool,
}

impl WalkResult {
    fn stopped(stop: WalkStop, saw_unreadable_directory: bool) -> Self {
        Self {
            stop,
            saw_unreadable_directory,
        }
    }
}

/// Drop roughly the oldest tenth of the index when it is full.
///
/// Batched on purpose: evicting one entry per insert would rescan-and-evict in
/// a loop once the cap is reached, which is the worst possible steady state.
fn evict_oldest(entries: &mut HashMap<PathBuf, IndexEntry>) {
    let mut ages: Vec<(PathBuf, i64)> = entries
        .iter()
        .map(|(path, entry)| (path.clone(), entry.updated_at))
        .collect();
    ages.sort_by_key(|(_, updated_at)| *updated_at);
    for (path, _) in ages.into_iter().take(entries.len() / 10 + 1) {
        entries.remove(&path);
    }
}

/// Refuse a root that would turn a scan into a filesystem crawl.
///
/// The roots are compiled in, so this is a guard against a future descriptor
/// rather than against a caller. It costs nothing and it is the difference
/// between a bug and an incident.
fn is_admissible_root(root: &Path) -> bool {
    if !root.is_absolute() {
        return false;
    }
    // A session root is always several levels below the home directory. `/`,
    // `/Users`, and `~` itself are never one.
    root.components().count() >= 4
}

/// Read one file's header within the byte and record budgets.
///
/// The file is opened read-only, its size is not trusted, and the reader is
/// hard-capped by `take`, so a single enormous line cannot pull the file into
/// memory. Parse failures are silent by design: the file's contents must never
/// reach a log, and the caller only needs to know that no header was produced.
fn read_header(adapter: &'static dyn SessionSourceAdapter, path: &Path) -> Option<SessionHeader> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(MAX_HEADER_BYTES));
    let mut header = SessionHeader::default();
    let mut line = String::new();

    for _ in 0..MAX_HEADER_RECORDS {
        line.clear();
        // A file containing invalid UTF-8 - a binary file that happens to carry
        // a session-shaped name - stops here rather than being scanned byte by
        // byte for something that looks like JSON.
        let read = reader.read_line(&mut line).ok()?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        adapter.absorb(&record, &mut header);
        if header.first_prompt.is_none() {
            header.first_prompt = adapter.first_prompt(&record);
        }
        // Not `is_complete`. Identity usually arrives in the first record and
        // the name never does, so stopping at identity is what produced a list
        // of rows all called "Codex session".
        if header.is_settled() {
            return Some(header);
        }
    }
    // Identity is the provider's definition of a session. A title is optional
    // presentation metadata: Codex can replay enough machine context before
    // the first authored turn to exhaust this bounded reader. Refusing such a
    // file loses a real session merely because its preferred title is outside
    // the title window. The catalog uses the provider's short native id when
    // `best_title` is absent, so the row is still distinct and tellable.
    header.is_complete().then_some(header)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_sessions::providers::adapter;
    use std::fs;
    use std::time::Duration;

    fn temp_home(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "exec-index-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&base).expect("temp home");
        base
    }

    fn write_codex_session(home: &Path, id: &str, cwd: &Path) -> PathBuf {
        let directory = home.join(".codex/sessions/2026/09/07");
        fs::create_dir_all(&directory).expect("session directory");
        let path = directory.join(format!("rollout-{id}.jsonl"));
        fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"{id}\",\"cwd\":\"{}\"}}}}\n\
                 {{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":[{{\"type\":\"input_text\",\"text\":\"Fix the session list\"}}]}}}}\n",
                cwd.display()
            ),
        )
        .expect("write session");
        path
    }

    fn repository(home: &Path, name: &str) -> PathBuf {
        let work = home.join(name);
        fs::create_dir_all(work.join(".git")).expect("git dir");
        work
    }

    fn deadline() -> Instant {
        Instant::now() + Duration::from_millis(super::super::types::PROVIDER_DEADLINE_MS as u64)
    }

    #[test]
    fn date_named_children_are_visited_newest_first() {
        let mut directories = vec![PathBuf::from("2026"), PathBuf::from("2025")];
        let mut files = vec![
            PathBuf::from("rollout-2026-09-07T10-00-00.jsonl"),
            PathBuf::from("rollout-2026-09-07T12-00-00.jsonl"),
        ];

        order_children(&mut directories, &mut files);

        // `walk` uses `pop`, so the final directory is the first visited.
        assert_eq!(directories.pop(), Some(PathBuf::from("2026")));
        assert_eq!(
            files,
            vec![
                PathBuf::from("rollout-2026-09-07T12-00-00.jsonl"),
                PathBuf::from("rollout-2026-09-07T10-00-00.jsonl"),
            ]
        );
    }

    #[test]
    fn a_warm_refresh_reparses_nothing() {
        let home = temp_home("warm");
        let work = repository(&home, "vox");
        write_codex_session(&home, "one", &work);
        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();

        let cold = index.refresh_provider(codex, &home, deadline());
        assert_eq!(cold.parsed, 1);
        let warm = index.refresh_provider(codex, &home, deadline());
        assert_eq!(warm.examined, 1);
        assert_eq!(warm.parsed, 0, "an unchanged file must not be reopened");

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn rows_are_filtered_by_repository_identity() {
        let home = temp_home("filter");
        let mine = repository(&home, "vox");
        let other = repository(&home, "other");
        write_codex_session(&home, "mine", &mine);
        write_codex_session(&home, "other", &other);
        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        index.refresh_provider(codex, &home, deadline());

        let identity = super::super::repository_match::resolve_identity(&mine).expect("identity");
        let rows = index.rows_for(identity);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].provider_session_id, "mine");

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_deleted_session_leaves_the_index_after_a_complete_refresh() {
        let home = temp_home("prune");
        let work = repository(&home, "vox");
        let path = write_codex_session(&home, "gone", &work);
        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        index.refresh_provider(codex, &home, deadline());
        assert!(index.entry(&path).is_some());

        fs::remove_file(&path).expect("delete session");
        index.refresh_provider(codex, &home, deadline());
        assert!(index.entry(&path).is_none());

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_missing_provider_directory_is_absent_and_not_a_failure() {
        let home = temp_home("absent");
        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        let report = index.refresh_provider(codex, &home, deadline());
        assert_eq!(report.outcome, ProviderOutcome::Absent);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn malformed_and_oversized_files_are_rejected_without_panicking() {
        let home = temp_home("hostile");
        let directory = home.join(".codex/sessions/2026/09/07");
        fs::create_dir_all(&directory).expect("directory");
        fs::write(directory.join("rollout-a.jsonl"), "not json at all\n").expect("garbage");
        fs::write(directory.join("rollout-b.jsonl"), vec![0u8; 4096]).expect("binary");
        fs::write(
            directory.join("rollout-c.jsonl"),
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"{}\"}}}}\n",
                "x".repeat(9000)
            ),
        )
        .expect("oversized field");

        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        let report = index.refresh_provider(codex, &home, deadline());
        assert_eq!(report.examined, 3);
        assert!(index
            .rows_for(RepositoryIdentity {
                device: 0,
                inode: 0
            })
            .is_empty());

        // Rejections are remembered, so a second pass opens none of them again.
        let second = index.refresh_provider(codex, &home, deadline());
        assert_eq!(second.admitted, 0);

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_changed_file_is_reparsed() {
        let home = temp_home("changed");
        let work = repository(&home, "vox");
        let path = write_codex_session(&home, "first", &work);
        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        index.refresh_provider(codex, &home, deadline());

        // Same path, different content and therefore a different fingerprint.
        fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"second\",\"cwd\":\"{}\"}}}}\n\
                 {{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":[{{\"type\":\"input_text\",\"text\":\"Fix the session list\"}}]}}}}\n",
                work.display()
            ),
        )
        .expect("rewrite");
        let report = index.refresh_provider(codex, &home, deadline());
        assert_eq!(report.admitted, 1);
        assert_eq!(
            index.entry(&path).expect("entry").provider_session_id,
            "second"
        );

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn shallow_roots_are_refused() {
        assert!(!is_admissible_root(Path::new("/")));
        assert!(!is_admissible_root(Path::new("/Users")));
        assert!(!is_admissible_root(Path::new("relative/path")));
        assert!(is_admissible_root(Path::new("/Users/x/.codex/sessions")));
    }

    /// Codex records its identity before replaying instructions and other
    /// machine context. A large replay can consume the whole bounded title
    /// window before the first authored prompt appears. That is still a real
    /// provider session for this repository, and its stable native id gives
    /// the catalog an honest fallback name.
    #[test]
    fn indexes_a_codex_session_when_its_first_prompt_is_beyond_the_title_window() {
        let home = temp_home("codex-large-preamble");
        let work = repository(&home, "vox");
        let directory = home.join(".codex/sessions/2026/09/07");
        fs::create_dir_all(&directory).expect("session directory");
        let path = directory.join("rollout-large-preamble.jsonl");
        fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"large-preamble\",\"cwd\":\"{}\"}}}}\n{{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"developer\",\"content\":[{{\"type\":\"input_text\",\"text\":\"{}\"}}]}}}}\n",
                work.display(),
                "x".repeat((MAX_HEADER_BYTES as usize) + 1),
            ),
        )
        .expect("write session");

        let codex = adapter("codex").expect("codex adapter");
        let index = SessionIndex::new();
        index.refresh_provider(codex, &home, deadline());

        let identity = super::super::repository_match::resolve_identity(&work).expect("identity");
        assert!(
            index.entry(&path).is_some(),
            "a complete provider identity remains indexable without a prompt title"
        );
        assert_eq!(index.rows_for(identity).len(), 1);

        let _ = fs::remove_dir_all(&home);
    }
}
