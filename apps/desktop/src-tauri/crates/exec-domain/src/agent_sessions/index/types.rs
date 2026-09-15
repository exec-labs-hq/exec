use super::*;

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
pub(in crate::agent_sessions::index) struct RejectedEntry {
    pub(in crate::agent_sessions::index) provider_id: &'static str,
    pub(in crate::agent_sessions::index) fingerprint: FileFingerprint,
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
    pub(in crate::agent_sessions::index) fn proves_absence(self) -> bool {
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
pub(in crate::agent_sessions::index) struct IndexState {
    pub(in crate::agent_sessions::index) usable: HashMap<PathBuf, IndexEntry>,
    pub(in crate::agent_sessions::index) rejected: HashMap<PathBuf, RejectedEntry>,
    /// OpenCode sessions, keyed by their `ses_...` id. They share one live
    /// database file, so they cannot be keyed by path like file transcripts.
    pub(in crate::agent_sessions::index) opencode: HashMap<String, IndexEntry>,
    /// Antigravity sessions, keyed by their conversation UUID.
    pub(in crate::agent_sessions::index) antigravity: HashMap<String, IndexEntry>,
}

pub struct SessionIndex {
    pub(in crate::agent_sessions::index) state: Mutex<IndexState>,
    pub(in crate::agent_sessions::index) identities: IdentityCache,
}
