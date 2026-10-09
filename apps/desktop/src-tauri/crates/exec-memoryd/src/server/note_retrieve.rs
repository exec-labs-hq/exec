//! Agent reads select one trusted checkout, then apply scope/status before IDs.
use super::note_retrieve_output::item;
use crate::{
    db::note_access,
    search::{
        lexical,
        searcher::{self, SearchOptions},
    },
};
use exec_memory_protocol::*;
use rusqlite::Connection;
#[path = "note_cursor.rs"]
mod note_cursor;
use note_cursor::Cursor;

pub(crate) fn selected_checkout(
    conn: &Connection,
    project: Option<&str>,
    bound: Option<&CheckoutContext>,
) -> Result<Option<CheckoutContext>, MemoryProtocolError> {
    if let Some(context) = bound {
        if project.is_some_and(|id| id != context.project_id) {
            return Err(MemoryProtocolError::Unauthorized(
                "Memory is outside the bound project".into(),
            ));
        }
        let store = note_access::store(conn)?;
        note_access::checkout_lane(&store, context)?;
        return Ok(Some(context.clone()));
    }
    let Some(project) = project else {
        return Ok(None);
    };
    let id = crate::projects::resolve_known_project(conn, project)?
        .ok_or_else(|| MemoryProtocolError::NotFound("Unknown memory project".into()))?;
    let root = crate::projects::known_roots(conn, &id)?
        .into_iter()
        .next()
        .ok_or_else(|| MemoryProtocolError::NotFound("No usable project checkout".into()))?;
    Ok(Some(CheckoutContext {
        project_id: id,
        root_path: root,
        session_id: None,
    }))
}

pub(crate) fn retrieve(
    conn: &Connection,
    request: &RetrieveRequest,
    bound: Option<&CheckoutContext>,
) -> Result<RetrievePage, MemoryProtocolError> {
    validate(request)?;
    let context = selected_checkout(conn, request.project_id.as_deref(), bound)?;
    if request.scope == RetrievalScope::Project && context.is_none() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose a memory project".into(),
        ));
    }
    let project = if request.scope == RetrievalScope::Personal {
        None
    } else {
        context.as_ref()
    };
    let store = note_access::store(conn)?;
    let mut records = Vec::new();
    if request.scope != RetrievalScope::Project {
        let lane = store.personal_lane().map_err(note_access::note_error)?;
        records.extend(note_access::lane_records(conn, &store, &lane, None)?);
    }
    if let Some(context) = project {
        let lane = note_access::checkout_lane(&store, context)?;
        records.extend(note_access::lane_records(
            conn,
            &store,
            &lane,
            Some(context.project_id.clone()),
        )?);
    }
    records.sort_by(|a, b| a.path.cmp(&b.path));
    let generation = note_cursor::source_generation(&records);
    let mut filters = request.clone();
    filters.cursor = None;
    filters.limit = None;
    let signature =
        crate::notes::content_hash(serde_json::to_vec(&(filters, &context)).unwrap().as_slice());
    let since = request
        .updated_since
        .as_deref()
        .map(chrono::DateTime::parse_from_rfc3339)
        .transpose()
        .map_err(|_| MemoryProtocolError::InvalidRequest("Invalid update time".into()))?
        .map(|t| t.timestamp());
    records.retain(|m| {
        status_matches(m.status, request.status)
            && since.is_none_or(|since| m.updated_at >= since)
            && request.labels.iter().all(|label| {
                m.labels
                    .iter()
                    .any(|stored| stored.eq_ignore_ascii_case(label))
            })
            && request.id.as_deref().is_none_or(|id| m.id == id)
            && request.path.as_deref().is_none_or(|path| {
                m.path
                    .as_deref()
                    .and_then(|p| std::path::Path::new(p).file_name())
                    .is_some_and(|name| name == path)
            })
    });
    let exact = request.id.is_some() || request.path.is_some();
    let query = request
        .query
        .as_deref()
        .filter(|q| !q.trim().is_empty())
        .or(request.task.as_deref())
        .unwrap_or_default();
    let mut scored = if exact {
        records.into_iter().map(|m| (m, 1.0)).collect::<Vec<_>>()
    } else if query.trim().is_empty() {
        cap_ranked(records).into_iter().map(|m| (m, 0.5)).collect()
    } else {
        // Retrieval pages cover every eligible note within the per-lane ranking bound.
        let candidates = cap_ranked(records);
        let candidate_count = candidates.len().max(1);
        let options = SearchOptions {
            query,
            project_id: project.map(|c| c.project_id.as_str()),
            include_global: request.scope != RetrievalScope::Project,
            status: None,
            limit: Some(candidate_count),
            checkout: project,
            ..Default::default()
        };
        // Status was already filtered. Build documents directly for `all` status.
        let by_path = candidates
            .iter()
            .map(|m| ((m.id.clone(), m.path.clone()), m.clone()))
            .collect::<std::collections::BTreeMap<_, _>>();
        let docs = candidates
            .into_iter()
            .map(lexical::Document::new)
            .collect::<Vec<_>>();
        searcher::rank_snapshot(conn, &options, &docs, candidate_count)?
            .results
            .into_iter()
            .filter_map(|hit| {
                by_path
                    .get(&(hit.memory_id, hit.path))
                    .cloned()
                    .map(|m| (m, hit.score))
            })
            .collect()
    };
    if request.sort == RetrievalSort::Recent || query.is_empty() {
        scored.sort_by(|a, b| {
            b.0.updated_at
                .cmp(&a.0.updated_at)
                .then(a.0.id.cmp(&b.0.id))
        });
    } else {
        scored.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.id.cmp(&b.0.id)));
    }
    let generation = note_cursor::ranked_generation(&generation, &scored);
    let offset = note_cursor::offset(request.cursor.as_deref(), &generation, &signature)?;
    let total = scored.len();
    if offset > total {
        return Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory cursor position".into(),
        ));
    }
    let limit = request.limit.unwrap_or(5);
    let next = (offset + limit).min(total);
    let next_cursor = (next < total).then(|| {
        serde_json::to_string(&Cursor {
            generation,
            filters: signature,
            offset: next,
        })
        .unwrap()
    });
    let items = scored
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(mut m, score)| {
            note_access::hydrate_record(conn, &mut m)?;
            item(m, score, request.detail)
        })
        .collect::<Result<_, _>>()?;
    Ok(RetrievePage {
        items,
        total,
        truncated: next < total,
        next_cursor,
        mode: if exact {
            "exact"
        } else if query.is_empty() {
            "recent"
        } else {
            "lexical"
        }
        .into(),
    })
}
fn cap_ranked(mut records: Vec<MemoryRecord>) -> Vec<MemoryRecord> {
    records.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.path.cmp(&b.path)));
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    records.retain(|m| {
        let lane = m
            .path
            .as_deref()
            .and_then(|p| std::path::Path::new(p).parent())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let count = counts.entry(lane).or_default();
        *count += 1;
        *count <= 2000
    });
    records
}
fn status_matches(actual: MemoryStatus, requested: RetrievalStatus) -> bool {
    requested == RetrievalStatus::All
        || matches!(
            (actual, requested),
            (MemoryStatus::Active, RetrievalStatus::Active)
                | (MemoryStatus::Archived, RetrievalStatus::Archived)
                | (MemoryStatus::Superseded, RetrievalStatus::Superseded)
        )
}
fn validate(request: &RetrieveRequest) -> Result<(), MemoryProtocolError> {
    let invalid = request.query.as_ref().is_some_and(|s| s.len() > 2000)
        || request.task.as_ref().is_some_and(|s| s.len() > 2000)
        || request.labels.len() > 4
        || request.labels.iter().any(|l| l.len() > 32)
        || request.limit.is_some_and(|l| !(1..=20).contains(&l))
        || request.cursor.as_ref().is_some_and(|s| s.len() > 4096)
        || (request.id.is_some() && request.path.is_some())
        || request.id.as_ref().is_some_and(|id| id.len() > 64)
        || request.path.as_ref().is_some_and(|p| {
            p.is_empty() || p.len() > 255 || p.contains(['/', '\\']) || p == "." || p == ".."
        });
    if invalid {
        Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory retrieval filters".into(),
        ))
    } else {
        Ok(())
    }
}
