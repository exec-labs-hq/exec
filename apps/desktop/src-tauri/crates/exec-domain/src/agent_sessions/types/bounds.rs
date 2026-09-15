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
