use std::path::Path;

use super::super::catalog::Snapshot;
use super::super::repository_match::fingerprint_of;
use super::super::types::{session_error, AgentSessionReason, CatalogRow, ResumeAvailability};
use crate::reliability::ServiceError;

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

    let actual_directory = match row.provider_id {
        "opencode" => super::super::providers::opencode::session_directory(home, session_id)
            .map_err(|error| match error {
                super::super::providers::opencode::OpenCodeReadError::Missing
                | super::super::providers::opencode::OpenCodeReadError::Unavailable => {
                    session_error(AgentSessionReason::SourceUnavailable)
                }
                super::super::providers::opencode::OpenCodeReadError::PermissionDenied => {
                    session_error(AgentSessionReason::SourcePermissionDenied)
                }
                super::super::providers::opencode::OpenCodeReadError::IncompatibleSchema => {
                    session_error(AgentSessionReason::SourceFormatChanged)
                }
                super::super::providers::opencode::OpenCodeReadError::TimedOut => {
                    session_error(AgentSessionReason::TimedOut)
                }
            })?,
        "antigravity" => super::super::providers::antigravity::session_directory(home, session_id)
            .map_err(|error| match error {
                super::super::providers::antigravity::AntigravityReadError::Missing
                | super::super::providers::antigravity::AntigravityReadError::Unavailable => {
                    session_error(AgentSessionReason::SourceUnavailable)
                }
                super::super::providers::antigravity::AntigravityReadError::PermissionDenied => {
                    session_error(AgentSessionReason::SourcePermissionDenied)
                }
                super::super::providers::antigravity::AntigravityReadError::IncompatibleSchema => {
                    session_error(AgentSessionReason::SourceFormatChanged)
                }
                super::super::providers::antigravity::AntigravityReadError::TimedOut => {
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
    super::super::providers::adapters()
        .iter()
        .flat_map(|adapter| adapter.roots(home))
        .collect()
}
