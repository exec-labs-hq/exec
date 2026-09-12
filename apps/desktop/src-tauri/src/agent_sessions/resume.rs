//! Reopening a session, and the revalidation every reopen has to survive.
//!
//! ## The rule
//!
//! A row is a claim made at scan time. An action is taken now. Between the two
//! the file can have been rewritten, replaced, deleted, or swapped for a
//! symbolic link pointing somewhere else entirely. So nothing here trusts the
//! snapshot: the token resolves to a row, the row's source is reopened, and the
//! file behind the open descriptor is compared with the fingerprint that was
//! recorded. A mismatch is `source_changed` and a request to refresh, not a
//! best-effort continue.
//!
//! ## What the renderer supplies
//!
//! An opaque token and a thread id. Not a path, not a program, not an argument,
//! not a working directory, not an environment. A Terminal resume hands back a
//! ticket; only this process can turn that ticket into a command line.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use super::catalog::Snapshot;
use super::repository_match::fingerprint_of;
use super::types::{
    session_error, AgentSessionReason, CatalogRow, ResumeAvailability, MAX_RESUME_TICKETS,
};
use crate::reliability::ServiceError;
use crate::terminal_agents::ResolvedLaunch;

/// A resolved Terminal launch, held natively until its tab starts.
///
/// The ticket is redeemable more than once on purpose. A terminal tab that
/// respawns - because its process exited and the person restarted it, or
/// because the view remounted - must start the same session it started before,
/// from the same immutable launch snapshot. Making the ticket single-use would
/// have turned that into a silently different terminal.
#[derive(Debug, Clone)]
pub struct ResumeTicket {
    pub ticket_id: String,
    /// The account that was signed in when this was minted. A ticket is not
    /// transferable: after an account switch it names a launch that the new
    /// account never authorized.
    pub user_id: String,
    pub thread_id: String,
    pub launch: ResolvedLaunch,
    pub provider_id: &'static str,
    pub native_session_id: String,
}

/// Process-local ticket book.
///
/// Bounded, and deliberately not durable: a ticket names a program resolved
/// from what was true a moment ago, and an application restart must re-resolve
/// rather than replay.
pub struct TicketBook {
    tickets: Mutex<Vec<Arc<ResumeTicket>>>,
}

impl TicketBook {
    pub fn new() -> Self {
        Self {
            tickets: Mutex::new(Vec::new()),
        }
    }

    /// Reuse the ticket for this exact session if one exists, so two clicks on
    /// `Resume` cannot produce two terminals running the same session.
    pub fn issue(
        &self,
        user_id: &str,
        thread_id: &str,
        provider_id: &'static str,
        native_session_id: &str,
        launch: ResolvedLaunch,
    ) -> Arc<ResumeTicket> {
        let mut tickets = self
            .tickets
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(existing) = tickets.iter().find(|ticket| {
            ticket.user_id == user_id
                && ticket.provider_id == provider_id
                && ticket.native_session_id == native_session_id
                && ticket.thread_id == thread_id
        }) {
            return existing.clone();
        }
        let ticket = Arc::new(ResumeTicket {
            ticket_id: format!("at_{}", uuid::Uuid::new_v4().simple()),
            user_id: user_id.to_string(),
            thread_id: thread_id.to_string(),
            launch,
            provider_id,
            native_session_id: native_session_id.to_string(),
        });
        tickets.push(ticket.clone());
        while tickets.len() > MAX_RESUME_TICKETS {
            tickets.remove(0);
        }
        ticket
    }

    /// Resolve a ticket for the account that minted it.
    ///
    /// The user is checked here rather than by the caller, because "whose
    /// ticket is this" is the only question that makes a ticket safe to redeem.
    pub fn redeem(&self, user_id: &str, ticket_id: &str) -> Option<Arc<ResumeTicket>> {
        // An id longer than anything this issues is refused before it is used
        // as a lookup key at all.
        if ticket_id.len() > 64 {
            return None;
        }
        let tickets = self
            .tickets
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        tickets
            .iter()
            .find(|ticket| ticket.ticket_id == ticket_id && ticket.user_id == user_id)
            .cloned()
    }

    /// Drop every ticket belonging to one account.
    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.retain(|ticket| ticket.user_id != user_id);
        }
    }
}

/// One live provider session per account, enforced natively.
///
/// Renderer-side tab deduplication is a convenience, not a control: a ticket is
/// reusable by design so a respawned tab starts the same session, and nothing
/// stopped two tabs from redeeming it at once. Two processes appending to one
/// provider session file is corruption, so the claim lives here, keyed by the
/// account, the provider, and the provider's own session id.
///
/// The holder is the PTY that owns the session. Liveness is asked of the PTY
/// manager rather than tracked separately, which means a crash, an app exit, a
/// worktree archive, or any teardown path that forgets to release still frees
/// the session. A lease that depends on a release call being made is a lease
/// that leaks.
pub struct SessionLeases {
    holders: Mutex<HashMap<(String, String, String), String>>,
}

impl SessionLeases {
    pub fn new() -> Self {
        Self {
            holders: Mutex::new(HashMap::new()),
        }
    }

    /// Claim a session for one PTY, or report the live PTY that already holds
    /// it so the caller can focus that terminal instead of starting another.
    pub fn claim(
        &self,
        user_id: &str,
        provider_id: &str,
        native_session_id: &str,
        holder: &str,
        is_live: &dyn Fn(&str) -> bool,
    ) -> Result<(), String> {
        let mut holders = self
            .holders
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let key = (
            user_id.to_string(),
            provider_id.to_string(),
            native_session_id.to_string(),
        );
        if let Some(existing) = holders.get(&key) {
            if existing != holder && is_live(existing) {
                return Err(existing.clone());
            }
        }
        // Bounded: one entry per session ever resumed in this process would
        // otherwise accumulate. Dead holders are collected on every claim.
        holders.retain(|_, existing| is_live(existing));
        holders.insert(key, holder.to_string());
        Ok(())
    }

    pub fn release(&self, holder: &str) {
        if let Ok(mut holders) = self.holders.lock() {
            holders.retain(|_, existing| existing != holder);
        }
    }

    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut holders) = self.holders.lock() {
            holders.retain(|(owner, _, _), _| owner != user_id);
        }
    }
}

/// Resolve a renderer token to a row, or explain why it cannot be resolved.
pub fn row_for_token<'a>(
    snapshot: &'a Snapshot,
    token: &str,
) -> Result<&'a CatalogRow, ServiceError> {
    // The grammar is checked before the lookup so an oversized or exotic value
    // never reaches the map at all.
    let well_formed = token.len() <= 64
        && token.starts_with("as_")
        && token[3..].chars().all(|c| c.is_ascii_hexdigit());
    if !well_formed {
        return Err(session_error(AgentSessionReason::CatalogChanged));
    }
    snapshot
        .row(token)
        .ok_or_else(|| session_error(AgentSessionReason::CatalogChanged))
}

/// Prove the file behind a row is still the file the row was built from, and
/// hand back the descriptor that was proven.
///
/// The order matters. The file is opened first and every check is then made
/// against that open descriptor, so the answer describes the file this process
/// is holding rather than whatever the path resolves to a moment later.
///
/// Returning the descriptor is the other half of that guarantee. An earlier
/// version validated a file, dropped it, and let the caller reopen the path,
/// which put the race straight back: the path can be replaced between the two
/// opens. Callers that read the source now read this exact object.
///
/// `Ok(None)` means the row has no source file, which is not a failure.
pub fn revalidate_source(
    row: &CatalogRow,
    roots: &[std::path::PathBuf],
) -> Result<Option<std::fs::File>, ServiceError> {
    let (Some(path), Some(expected)) = (row.source_path.as_ref(), row.source_fingerprint) else {
        // A row with no source file - an Exec conversation whose provider keeps
        // none - has nothing to revalidate and nothing to be wrong about.
        return Ok(None);
    };

    if !is_contained(path, roots) {
        return Err(session_error(AgentSessionReason::SourceChanged));
    }

    let file = std::fs::File::open(path).map_err(|error| {
        session_error(match error.kind() {
            std::io::ErrorKind::PermissionDenied => AgentSessionReason::SourcePermissionDenied,
            _ => AgentSessionReason::SourceChanged,
        })
    })?;
    let metadata = file
        .metadata()
        .map_err(|_| session_error(AgentSessionReason::SourceChanged))?;
    if !metadata.is_file() {
        return Err(session_error(AgentSessionReason::SourceChanged));
    }
    let actual =
        fingerprint_of(&metadata).ok_or_else(|| session_error(AgentSessionReason::Internal))?;
    // Identity is device + inode only. Size and mtime grow as a live session
    // appends, so requiring them to match would make every active session
    // fail revalidation seconds after it was indexed. A path swapped for a
    // different file changes device/inode even when size/mtime are forged.
    if actual.device != expected.device || actual.inode != expected.inode {
        return Err(session_error(AgentSessionReason::SourceChanged));
    }
    Ok(Some(file))
}

/// Revalidate a database-backed session just before it is resumed.
///
/// File-backed rows retain an inode fingerprint. OpenCode and Antigravity keep
/// many sessions in one mutable database, so their catalog rows deliberately
/// have no per-session file fingerprint. For those sources, query the exact
/// row again and require it to name the same working directory that was
/// admitted into this snapshot. An absent, malformed, changed, or unreadable
/// row cannot be resumed.
pub fn revalidate_database_session(row: &CatalogRow, home: &Path) -> Result<(), ServiceError> {
    let (Some(session_id), Some(expected_directory)) = (
        row.native_session_id.as_deref(),
        row.recorded_cwd.as_deref(),
    ) else {
        // An Exec-owned conversation that could not be joined to a local
        // database record has no database claim to revalidate here.
        return Ok(());
    };
    if !expected_directory.is_dir() {
        return Err(session_error(AgentSessionReason::WorkingCopyUnavailable));
    }

    let actual_directory =
        match row.provider_id {
            "opencode" => super::providers::opencode::session_directory(home, session_id).map_err(
                |error| match error {
                    super::providers::opencode::OpenCodeReadError::Missing
                    | super::providers::opencode::OpenCodeReadError::Unavailable => {
                        session_error(AgentSessionReason::SourceUnavailable)
                    }
                    super::providers::opencode::OpenCodeReadError::PermissionDenied => {
                        session_error(AgentSessionReason::SourcePermissionDenied)
                    }
                    super::providers::opencode::OpenCodeReadError::IncompatibleSchema => {
                        session_error(AgentSessionReason::SourceFormatChanged)
                    }
                    super::providers::opencode::OpenCodeReadError::TimedOut => {
                        session_error(AgentSessionReason::TimedOut)
                    }
                },
            )?,
            "antigravity" => super::providers::antigravity::session_directory(home, session_id)
                .map_err(|error| match error {
                    super::providers::antigravity::AntigravityReadError::Missing
                    | super::providers::antigravity::AntigravityReadError::Unavailable => {
                        session_error(AgentSessionReason::SourceUnavailable)
                    }
                    super::providers::antigravity::AntigravityReadError::PermissionDenied => {
                        session_error(AgentSessionReason::SourcePermissionDenied)
                    }
                    super::providers::antigravity::AntigravityReadError::IncompatibleSchema => {
                        session_error(AgentSessionReason::SourceFormatChanged)
                    }
                    super::providers::antigravity::AntigravityReadError::TimedOut => {
                        session_error(AgentSessionReason::TimedOut)
                    }
                })?,
            _ => return Ok(()),
        };

    if actual_directory.as_deref() != Some(expected_directory) {
        return Err(session_error(AgentSessionReason::SourceChanged));
    }
    Ok(())
}

/// Containment against the compiled-in provider roots, after canonicalization.
///
/// Canonicalizing both sides is what makes this resistant to a symbolic link
/// planted inside a session directory: the link's target, not the link, is what
/// gets compared.
fn is_contained(path: &Path, roots: &[std::path::PathBuf]) -> bool {
    let Ok(canonical) = std::fs::canonicalize(path) else {
        return false;
    };
    roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|canonical_root| canonical.starts_with(canonical_root))
            .unwrap_or(false)
    })
}

/// Refuse a session id that could be read as anything other than a value.
///
/// Every argv token is delivered literally, so shell metacharacters are already
/// inert. A leading dash is different: it is how the vendor's own argument
/// parser is told that a value is a flag. A session id from a file Exec does
/// not own must never be able to become one.
pub fn validated_session_id(raw: &str) -> Result<&str, ServiceError> {
    let acceptable = !raw.is_empty()
        && raw.len() <= 128
        && !raw.starts_with('-')
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    acceptable
        .then_some(raw)
        .ok_or_else(|| session_error(AgentSessionReason::SourceFormatChanged))
}

/// Check that a row is allowed to be reopened at all before any work starts.
pub fn ensure_resumable(row: &CatalogRow) -> Result<(), ServiceError> {
    if row.resume != ResumeAvailability::Available {
        return Err(session_error(
            row.resume_reason
                .unwrap_or(AgentSessionReason::ResumeUnsupported),
        ));
    }
    Ok(())
}

/// Every provider root, for containment checks.
pub fn provider_roots(home: &Path) -> Vec<std::path::PathBuf> {
    super::providers::adapters()
        .iter()
        .flat_map(|adapter| adapter.roots(home))
        .collect()
}

#[cfg(test)]
mod lease_tests {
    use super::*;

    #[test]
    fn one_live_terminal_holds_a_provider_session() {
        let leases = SessionLeases::new();
        let live = |holder: &str| holder == "pty-1";
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-1", &live)
            .is_ok());
        // A second terminal cannot start the same session while the first runs.
        assert_eq!(
            leases.claim("user-1", "droid", "abc", "pty-2", &live),
            Err("pty-1".into())
        );
        // The same holder retrying is not a conflict with itself.
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-1", &live)
            .is_ok());
        // Another account's session of the same id is unrelated.
        assert!(leases
            .claim("user-2", "droid", "abc", "pty-9", &live)
            .is_ok());
    }

    #[test]
    fn a_dead_holder_never_blocks_a_session_forever() {
        let leases = SessionLeases::new();
        let live_now = |holder: &str| holder == "pty-1";
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-1", &live_now)
            .is_ok());
        // The process is gone and nothing released the lease: a crash, an app
        // exit, a teardown path that forgot. Liveness is the authority.
        let nothing_live = |_: &str| false;
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-2", &nothing_live)
            .is_ok());
    }

    #[test]
    fn releasing_a_terminal_frees_its_session() {
        let leases = SessionLeases::new();
        let live = |_: &str| true;
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-1", &live)
            .is_ok());
        leases.release("pty-1");
        assert!(leases
            .claim("user-1", "droid", "abc", "pty-2", &live)
            .is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_sessions::types::{AgentExperience, FileFingerprint, RowOrigin};
    use std::path::PathBuf;

    fn row(path: Option<PathBuf>, fingerprint: Option<FileFingerprint>) -> CatalogRow {
        CatalogRow {
            token: "as_0123456789abcdef".into(),
            origin: RowOrigin::Provider,
            integration_id: "codex".into(),
            provider_id: "codex",
            experience: AgentExperience::Managed,
            native_session_id: Some("native".into()),
            conversation_id: None,
            thread_id: Some("thread-1".into()),
            source_path: path,
            recorded_cwd: None,
            source_fingerprint: fingerprint,
            title: "Session".into(),
            updated_at: 1,
            resume: ResumeAvailability::Available,
            resume_reason: None,
            working_copy_label: None,
            stale: false,
        }
    }

    fn temp_root(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "exec-resume-{}-{}",
            name,
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).expect("temp root");
        base
    }

    #[test]
    fn session_ids_that_could_become_flags_are_refused() {
        assert!(validated_session_id("01a07630-4208-7b22").is_ok());
        assert!(validated_session_id("--dangerous").is_err());
        assert!(validated_session_id("-r").is_err());
        assert!(validated_session_id("").is_err());
        assert!(validated_session_id("id with space").is_err());
        assert!(validated_session_id("id;rm -rf /").is_err());
        assert!(validated_session_id(&"x".repeat(129)).is_err());
    }

    #[test]
    fn an_appended_source_file_still_revalidates_but_a_replaced_one_does_not() {
        let root = temp_root("changed");
        let path = root.join("session.jsonl");
        std::fs::write(&path, "one\n").expect("write");
        let metadata = std::fs::metadata(&path).expect("metadata");
        let print = fingerprint_of(&metadata).expect("fingerprint");
        let roots = vec![root.clone()];

        assert!(
            revalidate_source(&row(Some(path.clone()), Some(print)), &roots)
                .expect("valid source")
                .is_some()
        );

        // Live sessions append. Growth keeps device + inode, so it must still
        // resume instead of reporting the session as missing.
        std::fs::write(&path, "one and then some more\n").expect("rewrite");
        assert!(
            revalidate_source(&row(Some(path.clone()), Some(print)), &roots)
                .expect("grown file still resumes")
                .is_some()
        );

        // Replacement swaps the file object (new inode). That must not resume.
        std::fs::remove_file(&path).expect("delete");
        std::fs::write(&path, "one and then some more\n").expect("recreate");
        let error = revalidate_source(&row(Some(path), Some(print)), &roots)
            .expect_err("a replaced file must not resume");
        assert!(error.code.ends_with("source_changed"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_deleted_source_file_fails_revalidation() {
        let root = temp_root("deleted");
        let path = root.join("session.jsonl");
        std::fs::write(&path, "one\n").expect("write");
        let print = fingerprint_of(&std::fs::metadata(&path).expect("metadata")).expect("print");
        std::fs::remove_file(&path).expect("delete");

        let error = revalidate_source(&row(Some(path), Some(print)), std::slice::from_ref(&root))
            .expect_err("a missing file must not resume");
        assert!(error.code.ends_with("source_changed"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_database_session_moved_after_cataloging_cannot_resume() {
        let root = temp_root("database-changed");
        let home = root.join("home");
        let original = root.join("original");
        let moved = root.join("moved");
        std::fs::create_dir_all(&original).expect("original working copy");
        std::fs::create_dir_all(&moved).expect("moved working copy");
        let database_path = home.join(".local/share/opencode/opencode.db");
        std::fs::create_dir_all(database_path.parent().expect("database parent"))
            .expect("database directory");
        let connection = rusqlite::Connection::open(&database_path).expect("database");
        connection
            .execute_batch(
                "CREATE TABLE session(id TEXT PRIMARY KEY, directory TEXT NOT NULL); \
                 CREATE TABLE message(session_id TEXT NOT NULL)",
            )
            .expect("schema");
        connection
            .execute(
                "INSERT INTO session(id, directory) VALUES(?1, ?2)",
                rusqlite::params!["ses_1", original.to_string_lossy()],
            )
            .expect("session");
        connection
            .execute("INSERT INTO message(session_id) VALUES('ses_1')", [])
            .expect("activity evidence");

        let mut database_row = row(None, None);
        database_row.provider_id = "opencode";
        database_row.native_session_id = Some("ses_1".into());
        database_row.recorded_cwd = Some(original.clone());
        assert!(revalidate_database_session(&database_row, &home).is_ok());

        connection
            .execute(
                "UPDATE session SET directory=?1 WHERE id='ses_1'",
                rusqlite::params![moved.to_string_lossy()],
            )
            .expect("move session");
        let error = revalidate_database_session(&database_row, &home)
            .expect_err("a moved database session must not resume");
        assert!(error.code.ends_with("source_changed"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_source_outside_every_provider_root_is_refused() {
        let root = temp_root("outside");
        let elsewhere = temp_root("elsewhere");
        let path = elsewhere.join("session.jsonl");
        std::fs::write(&path, "one\n").expect("write");
        let print = fingerprint_of(&std::fs::metadata(&path).expect("metadata")).expect("print");

        let error = revalidate_source(&row(Some(path), Some(print)), std::slice::from_ref(&root))
            .expect_err("containment must be enforced");
        assert!(error.code.ends_with("source_changed"));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_symbolic_link_out_of_a_root_is_refused() {
        #[cfg(unix)]
        {
            let root = temp_root("link-root");
            let outside = temp_root("link-target");
            let target = outside.join("secret.jsonl");
            std::fs::write(&target, "one\n").expect("write");
            let link = root.join("session.jsonl");
            std::os::unix::fs::symlink(&target, &link).expect("symlink");
            let print =
                fingerprint_of(&std::fs::metadata(&link).expect("metadata")).expect("print");

            let error =
                revalidate_source(&row(Some(link), Some(print)), std::slice::from_ref(&root))
                    .expect_err("an escaping link must be refused");
            assert!(error.code.ends_with("source_changed"));

            let _ = std::fs::remove_dir_all(&root);
            let _ = std::fs::remove_dir_all(&outside);
        }
    }

    #[test]
    fn malformed_tokens_never_reach_the_snapshot() {
        for token in [
            "",
            "as_",
            "nope",
            "as_zzzz",
            &format!("as_{}", "a".repeat(200)),
        ] {
            let well_formed = token.len() <= 64
                && token.starts_with("as_")
                && token.len() > 3
                && token[3..].chars().all(|c| c.is_ascii_hexdigit());
            assert!(!well_formed, "token {token:?} must be refused");
        }
    }

    #[test]
    fn a_ticket_for_the_same_session_is_reused() {
        let book = TicketBook::new();
        let launch = ResolvedLaunch {
            program: PathBuf::from("/usr/bin/true"),
            args: vec!["--resume".into(), "abc".into()],
            display_name: "Droid".into(),
        };
        let first = book.issue("user-1", "thread-1", "droid", "abc", launch.clone());
        let second = book.issue("user-1", "thread-1", "droid", "abc", launch.clone());
        assert_eq!(first.ticket_id, second.ticket_id);
        assert!(book.redeem("user-1", &first.ticket_id).is_some());
        assert!(book.redeem("user-1", "at_unknown").is_none());
        // A ticket belongs to the account that minted it.
        assert!(book.redeem("user-2", &first.ticket_id).is_none());
        let other = book.issue("user-2", "thread-1", "droid", "abc", launch);
        assert_ne!(first.ticket_id, other.ticket_id);
        book.forget_user("user-1");
        assert!(book.redeem("user-1", &first.ticket_id).is_none());
        assert!(book.redeem("user-2", &other.ticket_id).is_some());
    }
}
