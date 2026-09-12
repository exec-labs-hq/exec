//! Shared types, bounds, and renderer-safe projections for Agent sessions.
//!
//! Everything here is either an internal fact this process owns or a
//! deliberately narrow projection of one. The two must not be merged: private
//! types carry paths and native identities, and none of them implement
//! `Serialize`.

use std::path::PathBuf;

use serde::Serialize;

use crate::reliability::ServiceError;

// ---------------------------------------------------------------------------
// Bounds
//
// One module owns every budget in this feature. A limit that lives beside the
// code that trips it is a limit that gets copied, drifts, and then disagrees
// with the test that was supposed to prove it.
// ---------------------------------------------------------------------------

/// Session roots examined per provider. Roots are compiled in, so this only
/// guards against a future descriptor growing without review.
pub const MAX_ROOTS_PER_PROVIDER: usize = 4;

/// Directory levels descended below a provider root.
pub const MAX_SCAN_DEPTH: usize = 5;

/// Entries collected from one directory before its stable traversal order is
/// determined. This bounds the memory needed to prefer current date-shaped
/// session directories over arbitrarily large unrelated folders.
pub const MAX_DIRECTORY_ENTRIES: usize = 20_000;

/// Directory entries examined per provider refresh, across all of its roots.
///
/// An entry that is already indexed and unchanged costs one `stat`, so this
/// bound is about a cold cache and a pathological history, not steady state.
pub const MAX_CANDIDATES_PER_PROVIDER: usize = 10_000;

/// Bytes read from the head of one session file while looking for its header.
///
/// Sized for the name, not the identity. Identity is in the first record for
/// three of four providers, but the first thing a person typed arrives after
/// the vendor's preamble, and Codex replays every applicable `AGENTS.md` as
/// message records before it. 256 KiB covers the real files measured on
/// 2026-09-07 with room to spare.
///
/// This is paid once per file, not once per refresh: the index is keyed by
/// `(device, inode, size, mtime)`, so a session already read costs one `stat`
/// no matter how large it grew afterwards.
pub const MAX_HEADER_BYTES: u64 = 256 * 1024;

/// Records inspected inside that window before a file is given up on.
///
/// Claude Code does not put its working directory in the first record, so the
/// reader has to walk forward. It must not walk forever.
pub const MAX_HEADER_RECORDS: usize = 400;

/// Rows retained for one repository snapshot.
///
/// Rows are sorted by recency before truncation and truncation is reported, so
/// a person with more history than this is told rather than quietly shown a
/// subset. See `AgentSessionReason::SourceLimited`.
pub const MAX_ROWS_PER_SNAPSHOT: usize = 2_000;

/// Repository snapshots kept in memory, least-recently-used first out.
pub const MAX_SNAPSHOTS: usize = 8;

/// Index entries retained across all providers.
///
/// The index is the reason a warm refresh is cheap. It is bounded because a
/// machine with a decade of sessions must not turn it into a leak.
pub const MAX_INDEX_ENTRIES: usize = 50_000;

/// Entries retained by the repository-identity memo.
pub const MAX_IDENTITY_ENTRIES: usize = 4_000;

/// Wall-clock budget for one provider inside a refresh.
pub const PROVIDER_DEADLINE_MS: u128 = 2_000;

/// Default and maximum renderer page sizes.
pub const DEFAULT_PAGE_SIZE: usize = 50;
pub const MAX_PAGE_SIZE: usize = 100;

/// Longest display title kept for a row, in user-perceived characters.
pub const MAX_TITLE_CHARS: usize = 80;

/// Live Terminal resume tickets retained. Redeeming one does not consume it, so
/// a tab that respawns after its process exits still starts the same session.
pub const MAX_RESUME_TICKETS: usize = 64;

// ---------------------------------------------------------------------------
// Reason codes
// ---------------------------------------------------------------------------

/// The complete, closed set of failure detail that crosses to the renderer.
///
/// Never a path, never an OS error string, never a parser message, never a
/// fragment of a transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSessionReason {
    /// A provider's session directory is missing or unreadable.
    SourceUnavailable,
    /// The operating system refused to read a provider directory or file.
    SourcePermissionDenied,
    /// The file backing a row changed or disappeared since it was indexed.
    SourceChanged,
    /// A provider's file layout no longer matches its reviewed adapter.
    SourceFormatChanged,
    /// A bound was reached. Results are correct but incomplete.
    SourceLimited,
    /// The active repository could not be identified.
    RepositoryUnavailable,
    /// The working copy the session ran in no longer exists.
    WorkingCopyUnavailable,
    /// This provider has no reviewed resume contract.
    ResumeUnsupported,
    /// The chosen continuation destination cannot accept this work.
    DestinationUnavailable,
    /// The snapshot behind a cursor or an id has been replaced.
    CatalogChanged,
    /// A bounded deadline expired.
    TimedOut,
    /// A defect. Deliberately opaque.
    Internal,
}

/// Namespace for every `ServiceError.code` this feature returns.
pub const AGENT_SESSION_ERROR_PREFIX: &str = "agent_session.";

/// Build a user-safe error whose `code` is the reason.
///
/// This mirrors `terminal_agents::agent_error`: `code` is already the stable,
/// closed-set, machine-readable name for what kind of failure this is, and a
/// second parallel token is how two fields drift apart. Real copy is composed
/// in `ui/console/agent-sessions/agent-session-copy.ts`.
pub fn session_error(reason: AgentSessionReason) -> ServiceError {
    let code = match reason {
        AgentSessionReason::SourceUnavailable => "source_unavailable",
        AgentSessionReason::SourcePermissionDenied => "source_permission_denied",
        AgentSessionReason::SourceChanged => "source_changed",
        AgentSessionReason::SourceFormatChanged => "source_format_changed",
        AgentSessionReason::SourceLimited => "source_limited",
        AgentSessionReason::RepositoryUnavailable => "repository_unavailable",
        AgentSessionReason::WorkingCopyUnavailable => "working_copy_unavailable",
        AgentSessionReason::ResumeUnsupported => "resume_unsupported",
        AgentSessionReason::DestinationUnavailable => "destination_unavailable",
        AgentSessionReason::CatalogChanged => "catalog_changed",
        AgentSessionReason::TimedOut => "timed_out",
        AgentSessionReason::Internal => "internal",
    };
    ServiceError::new(
        format!("{AGENT_SESSION_ERROR_PREFIX}{code}"),
        "This agent session is not available.",
        false,
    )
}

// ---------------------------------------------------------------------------
// Domain
// ---------------------------------------------------------------------------

/// Which Exec experience reopens a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentExperience {
    /// Reopens in the Exec chat UI through a Harness Host adapter.
    Managed,
    /// Reopens as a vendor CLI in a central Terminal tab.
    Terminal,
}

/// Where a row came from.
///
/// This distinction is the fix for the regression that replacing the
/// Conversations list would otherwise have caused. A conversation Exec owns is
/// one row whatever provider sessions sit under it, and it stays listed even
/// when its provider keeps no files, its worktree is gone, or its provider scan
/// failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RowOrigin {
    /// A durable Exec conversation, optionally joined to a provider session.
    Exec,
    /// A provider session Exec has never opened.
    Provider,
}

/// Whether the row can be reopened, and if not, why not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeAvailability {
    Available,
    Unavailable,
}

/// A file's identity, as cheap as `stat` and as strong as this needs to be.
///
/// Device and inode are what make this an identity rather than a guess: a file
/// swapped underneath a path changes them even when size and modification time
/// are forged to match.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileFingerprint {
    pub device: u64,
    pub inode: u64,
    pub size: u64,
    pub modified_ms: i64,
}

/// Canonical identity of a repository family.
///
/// Deliberately not a path. On macOS, path comparison is wrong twice: APFS is
/// case-insensitive by default, and it preserves both NFC and NFD spellings of
/// the same name. Two canonical strings can therefore differ while naming one
/// directory. Device and inode cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct RepositoryIdentity {
    pub device: u64,
    pub inode: u64,
}

/// One session as the catalog knows it, before projection.
///
/// `source_path` and `recorded_cwd` are private. They never leave this process.
#[derive(Debug, Clone)]
pub struct CatalogRow {
    /// Process-local opaque token. Unforgeable, snapshot-scoped, not a path.
    pub token: String,
    pub origin: RowOrigin,
    /// The Settings integration that owns this row.
    ///
    /// Unlike `provider_id`, this may be a validated custom terminal-agent id.
    /// It is the renderer-facing identity, so an enabled custom integration is
    /// never relabeled as an internal fallback merely because it has no
    /// reviewed historical source yet.
    pub integration_id: String,
    /// Stable reviewed source-adapter key.
    ///
    /// This stays a compiled-in value because it selects parser and resume
    /// behavior. It is intentionally separate from `integration_id`: a custom
    /// integration can be visible without gaining either capability.
    pub provider_id: &'static str,
    pub experience: AgentExperience,
    /// The opaque key needed by the underlying provider to reopen this session.
    ///
    /// It is a provider id for most harnesses. Pi requires its session-file
    /// locator instead, so provider identity is retained separately inside the
    /// native index and never projected to the renderer.
    pub native_session_id: Option<String>,
    /// The durable Exec conversation this row is, when it is one.
    pub conversation_id: Option<String>,
    /// The thread that owns the conversation, or the worktree the session ran
    /// in, when Exec has a thread for it.
    pub thread_id: Option<String>,
    pub source_path: Option<PathBuf>,
    /// The directory this session ran in, as its own transcript recorded it.
    ///
    /// Private, like `source_path`. It reaches a continuation handover and
    /// nowhere else: the renderer receives `working_copy_label`, which is a
    /// directory name, never a path.
    pub recorded_cwd: Option<PathBuf>,
    pub source_fingerprint: Option<FileFingerprint>,
    pub title: String,
    pub updated_at: i64,
    pub resume: ResumeAvailability,
    pub resume_reason: Option<AgentSessionReason>,
    /// Directory name of the working copy, when it differs from the active one.
    ///
    /// Absent means "the worktree you are looking at". Present means resuming
    /// this row will modify a different checkout, which is not a detail.
    pub working_copy_label: Option<String>,
    /// True when this row's provider failed during the last refresh and the
    /// row was carried forward from an earlier one.
    pub stale: bool,
}

// ---------------------------------------------------------------------------
// Renderer projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionSummary {
    /// The only handle the renderer ever holds for a session.
    pub id: String,
    pub origin: RowOrigin,
    pub experience: AgentExperience,
    /// Stable agent key for icon and label lookup. Never a path or a program.
    pub agent_id: String,
    pub title: String,
    /// Seconds since the Unix epoch. Formatting belongs to the renderer.
    pub updated_at: i64,
    pub resume: ResumeAvailability,
    pub resume_reason: Option<AgentSessionReason>,
    /// Present only when the session's working copy is not the active one.
    pub working_copy_label: Option<String>,
    pub can_continue: bool,
    pub stale: bool,
}

/// The state of one repository's catalog, as the renderer sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogStatus {
    /// Nothing has been scanned yet for this repository.
    Uninitialized,
    Ready,
    Empty,
    /// Usable, but at least one provider failed or was truncated.
    Partial,
    /// Nothing could be read and there was no earlier snapshot to keep.
    Failed,
    /// The requested generation no longer exists. Reload from page one.
    Changed,
}

/// What a checked integration contributed to one product surface.
///
/// Absence is never represented as zero. A source that cannot safely yield
/// history remains visible with one of these states instead of becoming a fake
/// empty session or a silently missing usage row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageState {
    Ready,
    NoLocalHistory,
    NoMatchingProject,
    UnsupportedHistory,
    UnsupportedVersion,
    PermissionNeeded,
    Partial,
    Limited,
    TimedOut,
    Unavailable,
}

/// Renderer-safe evidence summary for one enabled integration.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationCoverage {
    pub integration_id: String,
    pub display_name: String,
    pub state: CoverageState,
    pub records_examined: u64,
    pub records_admitted: u64,
    pub records_omitted: u64,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionCatalogPage {
    pub repository_id: String,
    pub generation: u64,
    pub status: CatalogStatus,
    pub rows: Vec<AgentSessionSummary>,
    /// Exactly one result for each currently enabled integration.
    pub coverage: Vec<IntegrationCoverage>,
    pub next_cursor: Option<String>,
    /// When this snapshot was built, in seconds since the Unix epoch.
    pub updated_at: Option<i64>,
    pub reason: Option<AgentSessionReason>,
    /// Total rows in the snapshot, so the surface can say "showing N of M".
    pub total: usize,
}

/// What the renderer needs after a session resume is admitted.
///
/// Every Agent sessions row opens through a native terminal ticket. No path,
/// program, argv, working directory, chat conversation, or imported history
/// enters the renderer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentSessionResumeOutcome {
    #[serde(rename_all = "camelCase")]
    Terminal {
        ticket_id: String,
        thread_id: String,
        title: String,
        agent_id: String,
        agent_name: String,
        icon: String,
    },
}

/// A composed continuation, ready for the delivery path its destination uses.
///
/// Note what is not here: the handover text. It stays in native memory and the
/// renderer carries `ticket_id`, which the delivering command redeems -
/// `harness_session_send` for a Managed destination, `pty_write_agent_prompt`
/// for a Terminal one. Returning the text would put the location of somebody's
/// prior session through the least-trusted layer for no purpose, since
/// JavaScript's only role was to hand it straight back.
///
/// `display_text` is what a Managed destination's visible timeline stores,
/// using the separation `harness_session_send` already provides. A Terminal
/// destination has no timeline, so it carries no display text.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentSessionContinueOutcome {
    #[serde(rename_all = "camelCase")]
    Managed {
        /// Where to start the destination session. Validated natively.
        harness_id: String,
        /// Single-use handle to the composed handover.
        ticket_id: String,
        display_text: String,
    },
    #[serde(rename_all = "camelCase")]
    Terminal {
        agent_id: String,
        agent_name: String,
        icon: String,
        ticket_id: String,
    },
}

// ---------------------------------------------------------------------------
// Display text
// ---------------------------------------------------------------------------

/// Make provider-authored text safe to render in a list row.
///
/// Titles come from files Exec does not own and did not validate. Left alone
/// they can carry ANSI escapes, newlines that break row geometry, and bidi
/// overrides that reorder the text around them - which is how one row can be
/// made to look like another. Everything outside a conservative set is dropped,
/// the result is length-capped, and an empty result is treated as no title.
pub fn sanitize_display_text(raw: &str) -> Option<String> {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_TITLE_CHARS * 4));
    let mut chars = 0usize;
    for character in raw.chars() {
        if chars >= MAX_TITLE_CHARS {
            cleaned.push('\u{2026}');
            break;
        }
        let dropped = character.is_control()
            // Bidirectional overrides and isolates.
            || matches!(character, '\u{200E}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
            // Zero-width and other invisible formatting.
            || matches!(character, '\u{200B}'..='\u{200D}' | '\u{2060}' | '\u{FEFF}')
            // Unassigned private use, which renders as a box or worse.
            || matches!(character, '\u{E000}'..='\u{F8FF}');
        if dropped {
            continue;
        }
        cleaned.push(character);
        chars += 1;
    }
    let trimmed = cleaned.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// What a session is called when its provider recorded no title and it opened
/// with nothing quotable.
///
/// A name, not a category. "Codex session" repeated down a rail identifies
/// nothing and cannot be told apart, searched for, or referred to out loud. The
/// session's own id is the one unique thing every provider guarantees, so a
/// short, stable prefix of it becomes the name: `Codex 01a07bc0e1a2`. That is also
/// what the vendors' own pickers show, so it matches what a person sees when
/// they run `codex resume` themselves.
///
/// Deliberately a prefix. A full UUID is not a name, and twelve characters
/// distinguish sessions created in the same burst - time-ordered ids share
/// their first eight - while staying short enough to read in a narrow rail.
pub fn fallback_title(display_name: &str, native_session_id: &str) -> String {
    let short: String = native_session_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(SHORT_SESSION_ID_CHARS)
        .collect();
    if short.is_empty() {
        return format!("{display_name} session");
    }
    format!("{display_name} {short}")
}

/// Characters of a provider session id used to name an untitled session.
const SHORT_SESSION_ID_CHARS: usize = 12;

#[cfg(test)]
mod tests {
    use super::*;

    /// A row has to be tellable apart from the row above it. This is the
    /// difference between a list and a wall of "Codex session".
    #[test]
    fn an_untitled_session_is_named_by_its_own_identity() {
        assert_eq!(
            fallback_title("Codex", "01a07bc0-1ee2-7cc2-b263-42a4ca3d31dd"),
            "Codex 01a07bc01ee2"
        );
        assert_ne!(
            fallback_title("Codex", "01a07bc0-1ee2-7cc2"),
            fallback_title("Codex", "01a07bb4-a5ec-7f92"),
            "two sessions must not share a name"
        );
        // Sessions created in the same burst share a time-ordered prefix, so
        // the name must reach past it to tell them apart.
        assert_ne!(
            fallback_title("Codex", "01a07c87-5867-7cd1-aaef-68ad3eb47187"),
            fallback_title("Codex", "01a07c87-45c0-77e0-a94e-dd87366d406f"),
            "same-burst sessions must not share a name"
        );
        // Separators are not identity, so they do not eat the budget.
        assert_eq!(fallback_title("Pi", "--01-a0-7b"), "Pi 01a07b");
        // A provider that recorded an unusable id still gets something sayable.
        assert_eq!(fallback_title("Droid", "///"), "Droid session");
    }

    /// The renderer reads these keys by name, and TypeScript cannot check the
    /// name against Rust. Nothing else proves the two sides agree.
    ///
    /// This is not hypothetical. Struct-variant fields need their own rename
    /// rule, or a Rust snake-case field silently drifts from the renderer.
    #[test]
    fn a_resume_outcome_serializes_the_keys_the_renderer_reads() {
        let terminal = serde_json::to_value(AgentSessionResumeOutcome::Terminal {
            ticket_id: "at_1".into(),
            thread_id: "thread-1".into(),
            title: "Fix the layout".into(),
            agent_id: "droid".into(),
            agent_name: "Droid".into(),
            icon: "droid".into(),
        })
        .expect("terminal serializes");
        assert_eq!(terminal["kind"], "terminal");
        assert_eq!(terminal["ticketId"], "at_1");
        assert_eq!(terminal["agentName"], "Droid");
        assert!(terminal.get("ticket_id").is_none());

        let page = serde_json::to_value(AgentSessionCatalogPage {
            repository_id: "repository-1".into(),
            generation: 1,
            status: CatalogStatus::Ready,
            rows: vec![AgentSessionSummary {
                id: "as_1".into(),
                origin: RowOrigin::Exec,
                experience: AgentExperience::Managed,
                agent_id: "codex".into(),
                title: "Fix the layout".into(),
                updated_at: 1,
                resume: ResumeAvailability::Available,
                resume_reason: None,
                working_copy_label: None,
                can_continue: true,
                stale: false,
            }],
            coverage: vec![IntegrationCoverage {
                integration_id: "codex".into(),
                display_name: "Codex".into(),
                state: CoverageState::Ready,
                records_examined: 1,
                records_admitted: 1,
                records_omitted: 0,
                stale: false,
            }],
            next_cursor: None,
            updated_at: Some(1),
            reason: None,
            total: 1,
        })
        .expect("page serializes");
        assert_eq!(page["repositoryId"], "repository-1");
        assert_eq!(page["rows"][0]["agentId"], "codex");
        assert_eq!(page["rows"][0]["canContinue"], true);
        assert_eq!(page["rows"][0]["workingCopyLabel"], serde_json::Value::Null);

        let continued = serde_json::to_value(AgentSessionContinueOutcome::Managed {
            harness_id: "codex".into(),
            ticket_id: "ac_1".into(),
            display_text: "Continuing".into(),
        })
        .expect("continuation serializes");
        assert_eq!(continued["kind"], "managed");
        assert_eq!(continued["harnessId"], "codex");
        assert_eq!(continued["ticketId"], "ac_1");
        assert_eq!(continued["displayText"], "Continuing");

        let terminal_continuation = serde_json::to_value(AgentSessionContinueOutcome::Terminal {
            agent_id: "terminal:curated:droid".into(),
            agent_name: "Droid".into(),
            icon: "droid".into(),
            ticket_id: "ac_2".into(),
        })
        .expect("terminal continuation serializes");
        assert_eq!(terminal_continuation["kind"], "terminal");
        assert_eq!(terminal_continuation["agentId"], "terminal:curated:droid");
        assert_eq!(terminal_continuation["agentName"], "Droid");
        assert_eq!(terminal_continuation["ticketId"], "ac_2");
    }

    #[test]
    fn sanitize_strips_control_and_bidi_characters() {
        let hostile = "safe\u{202E}drowssap\u{0007}\nmore";
        let cleaned = sanitize_display_text(hostile).expect("text remains");
        assert!(!cleaned.contains('\u{202E}'));
        assert!(!cleaned.contains('\n'));
        assert!(!cleaned.contains('\u{0007}'));
        assert!(cleaned.starts_with("safe"));
    }

    #[test]
    fn sanitize_caps_length_and_marks_truncation() {
        let long = "x".repeat(MAX_TITLE_CHARS * 3);
        let cleaned = sanitize_display_text(&long).expect("text remains");
        assert_eq!(cleaned.chars().count(), MAX_TITLE_CHARS + 1);
        assert!(cleaned.ends_with('\u{2026}'));
    }

    #[test]
    fn sanitize_rejects_text_with_nothing_left() {
        assert!(sanitize_display_text("\u{200B}\u{0000}   ").is_none());
    }
}
