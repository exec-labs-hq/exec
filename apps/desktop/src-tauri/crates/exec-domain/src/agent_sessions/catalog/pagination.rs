use super::super::types::{
    AgentSessionCatalogPage, AgentSessionReason, AgentSessionSummary, CatalogStatus,
    DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE,
};
use super::projection::summarize;
use super::types::Snapshot;

/// Project one page of a snapshot for the renderer.
///
/// A cursor from a replaced generation returns `CatalogStatus::Changed` with no
/// rows, which tells the hook to keep its scroll anchor and reload page one
/// rather than silently restarting the list.
pub fn page(
    snapshot: &Snapshot,
    cursor: Option<&str>,
    limit: Option<usize>,
) -> AgentSessionCatalogPage {
    let limit = limit.unwrap_or(DEFAULT_PAGE_SIZE).clamp(1, MAX_PAGE_SIZE);
    let start = match cursor {
        None => 0,
        Some(cursor) => match decode_cursor(cursor) {
            Some((generation, index)) if generation == snapshot.generation => index,
            _ => {
                return AgentSessionCatalogPage {
                    repository_id: snapshot.key.repository_id.clone(),
                    generation: snapshot.generation,
                    status: CatalogStatus::Changed,
                    rows: Vec::new(),
                    coverage: snapshot.coverage.clone(),
                    next_cursor: None,
                    updated_at: Some(snapshot.built_at),
                    reason: Some(AgentSessionReason::CatalogChanged),
                    total: snapshot.rows.len(),
                };
            }
        },
    };

    // Saturating, and clamped to the snapshot. A cursor is renderer input: even
    // though it is generation-checked, its index must never be able to overflow
    // an addition or index past the end of the row vector.
    let start = start.min(snapshot.rows.len());
    let end = start.saturating_add(limit).min(snapshot.rows.len());
    let rows: Vec<AgentSessionSummary> = snapshot.rows[start..end].iter().map(summarize).collect();
    let next_cursor = (end < snapshot.rows.len()).then(|| encode_cursor(snapshot.generation, end));

    AgentSessionCatalogPage {
        repository_id: snapshot.key.repository_id.clone(),
        generation: snapshot.generation,
        status: snapshot.status,
        rows,
        coverage: snapshot.coverage.clone(),
        next_cursor,
        updated_at: Some(snapshot.built_at),
        reason: snapshot.reason,
        total: snapshot.rows.len(),
    }
}

/// The empty page for a repository nothing has been scanned for yet.
pub fn uninitialized_page(repository_id: &str) -> AgentSessionCatalogPage {
    AgentSessionCatalogPage {
        repository_id: repository_id.to_string(),
        generation: 0,
        status: CatalogStatus::Uninitialized,
        rows: Vec::new(),
        coverage: Vec::new(),
        next_cursor: None,
        updated_at: None,
        reason: None,
        total: 0,
    }
}

/// Tell the renderer that a cached snapshot no longer matches current Settings.
///
/// The renderer treats this exactly like an invalidated cursor and requests a
/// fresh page, rather than briefly presenting a disabled agent as current.
pub fn changed_page(repository_id: &str) -> AgentSessionCatalogPage {
    AgentSessionCatalogPage {
        repository_id: repository_id.to_string(),
        generation: 0,
        status: CatalogStatus::Changed,
        rows: Vec::new(),
        coverage: Vec::new(),
        next_cursor: None,
        updated_at: None,
        reason: Some(AgentSessionReason::CatalogChanged),
        total: 0,
    }
}
/// A process-local, unforgeable row handle.
///
/// Random rather than derived. A derived id - even a hashed one - invites
/// somebody to try to construct one, and there is nothing to gain from making
/// this reversible: the mapping lives in the snapshot that minted it, so a
/// token from another repository, another generation, or another process simply
/// is not found.
pub fn mint_token() -> String {
    format!("as_{}", uuid::Uuid::new_v4().simple())
}

pub fn encode_cursor(generation: u64, index: usize) -> String {
    format!("{generation}:{index}")
}

fn decode_cursor(cursor: &str) -> Option<(u64, usize)> {
    if cursor.len() > 64 {
        return None;
    }
    let (generation, index) = cursor.split_once(':')?;
    Some((generation.parse().ok()?, index.parse().ok()?))
}
