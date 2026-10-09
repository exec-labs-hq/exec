//! Scope-bound, deterministic suspect selection for memory intake.

use chrono::Utc;
use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{CheckoutContext, MemoryDraft, MemoryRecord, SimilarMemory};

use crate::fingerprint::memory_fingerprint;
use crate::judge::thresholds::SUSPECTS_MAX;

pub fn exact_memory(
    conn: &Connection,
    draft: &MemoryDraft,
) -> Result<Option<MemoryRecord>, MemoryProtocolError> {
    exact_memory_checked(conn, draft, None)
}

pub fn exact_memory_checked(
    conn: &Connection,
    draft: &MemoryDraft,
    checkout: Option<&CheckoutContext>,
) -> Result<Option<MemoryRecord>, MemoryProtocolError> {
    let fingerprint = memory_fingerprint(&draft.title, &draft.lines);
    let mut found = scope_records(conn, draft, checkout)?.into_iter().find(|m| {
        memory_fingerprint(
            &m.title,
            &m.body.lines().map(str::to_string).collect::<Vec<_>>(),
        ) == fingerprint
    });
    if let Some(record) = &mut found {
        crate::db::note_access::hydrate_record(conn, record)?;
    }
    Ok(found)
}

fn scope_records(
    conn: &Connection,
    draft: &MemoryDraft,
    checkout: Option<&CheckoutContext>,
) -> Result<Vec<MemoryRecord>, MemoryProtocolError> {
    let records = if draft.scope_kind == exec_memory_protocol::MemoryScopeKind::UserGlobal {
        let store = crate::db::note_access::store(conn)?;
        let lane = store
            .personal_lane()
            .map_err(crate::db::note_access::note_error)?;
        crate::db::note_access::lane_records(conn, &store, &lane, None)?
    } else {
        crate::db::note_access::all_records(conn, draft.scope_id.as_deref(), checkout, false)?
    };
    Ok(records
        .into_iter()
        .filter(|m| {
            m.scope_kind == draft.scope_kind
                && m.scope_id == draft.scope_id
                && matches!(
                    m.status,
                    exec_memory_protocol::MemoryStatus::Active
                        | exec_memory_protocol::MemoryStatus::Archived
                )
        })
        .collect())
}

pub fn select_suspects_checked(
    conn: &Connection,
    draft: &MemoryDraft,
    checkout: Option<&CheckoutContext>,
) -> Result<Vec<MemoryRecord>, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let draft_words: Vec<String> = draft
        .title
        .split_whitespace()
        .map(str::to_lowercase)
        .collect();
    let mut scored = scope_records(conn, draft, checkout)?
        .into_iter()
        .filter_map(|memory| {
            let labels = memory
                .labels
                .iter()
                .filter(|label| draft.labels.contains(*label))
                .count() as i64;
            let title = memory.title.to_lowercase();
            let body = memory.body.to_lowercase();
            let text = draft_words
                .iter()
                .any(|word| title.contains(word) || body.contains(word))
                as i64;
            let recency = (memory.updated_at >= now - 30 * 24 * 60 * 60) as i64;
            (labels > 0 || text > 0).then_some((3 * labels + 2 * text + recency, memory))
        })
        .collect::<Vec<_>>();
    scored.sort_by(|(a, left), (b, right)| {
        b.cmp(a)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
            .then_with(|| left.id.cmp(&right.id))
    });
    let mut selected = scored
        .into_iter()
        .take(SUSPECTS_MAX)
        .map(|(_, m)| m)
        .collect::<Vec<_>>();
    for record in &mut selected {
        crate::db::note_access::hydrate_record(conn, record)?;
    }
    Ok(selected)
}

pub fn cards(memories: &[MemoryRecord]) -> Vec<SimilarMemory> {
    memories
        .iter()
        .map(|memory| SimilarMemory {
            id: memory.id.clone(),
            title: memory.title.clone(),
            first_lines: memory.body.lines().take(2).map(str::to_string).collect(),
            labels: memory.labels.clone(),
            status: memory.status,
            archived_at: memory.archived_at,
            path: memory.path.clone(),
            read_ref: memory.read_ref.clone(),
        })
        .collect()
}

/// Stable, bounded label vocabulary for the intake rubric.
pub fn known_labels_checked(
    conn: &Connection,
    draft: &MemoryDraft,
    checkout: Option<&CheckoutContext>,
) -> Result<Vec<String>, MemoryProtocolError> {
    let mut labels: Vec<String> = scope_records(conn, draft, checkout)?
        .into_iter()
        .flat_map(|m| m.labels)
        .collect();
    labels.sort();
    labels.dedup();
    labels.truncate(30);
    Ok(labels)
}
