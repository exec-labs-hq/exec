//! New tool dispatch uses agent-specific lanes; Console unions remain separate.
use super::note_retrieve;
use crate::db::{note_access, DbHandle};
use exec_memory_protocol::*;
use rusqlite::Connection;
use std::sync::Arc;

pub(crate) async fn dispatch(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::Retrieve { request, checkout } => {
            db.with_write(move |conn| {
                note_retrieve::retrieve(conn, &request, checkout.as_ref())
                    .map(MemoryResult::Retrieve)
            })
            .await
        }
        MemoryOp::NotesOverview {
            scope,
            project_id,
            checkout,
        } => {
            db.with_write(move |conn| {
                overview(conn, scope, project_id.as_deref(), checkout.as_ref())
                    .map(MemoryResult::NotesOverview)
            })
            .await
        }
        _ => Err(MemoryProtocolError::UnsupportedOperation(
            "Not a note tool".into(),
        )),
    }
}
fn overview(
    conn: &Connection,
    scope: RetrievalScope,
    project: Option<&str>,
    bound: Option<&CheckoutContext>,
) -> Result<NotesOverview, MemoryProtocolError> {
    let checkout = note_retrieve::selected_checkout(conn, project, bound)?;
    if scope == RetrievalScope::Project && checkout.is_none() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose a memory project".into(),
        ));
    }
    let mut result = NotesOverview {
        personal_index: None,
        project_index: None,
        personal_counts: LaneCounts::default(),
        project_counts: LaneCounts::default(),
        unreadable: vec![],
        project_id: checkout.as_ref().map(|c| c.project_id.clone()),
        project_root: checkout.as_ref().map(|c| c.root_path.clone()),
        incomplete: false,
    };
    let store = note_access::store(conn)?;
    let _writer = store
        .writes
        .lock()
        .map_err(|_| MemoryProtocolError::Internal("Memory writer unavailable".into()))?;
    let mut lanes = Vec::new();
    if scope != RetrievalScope::Project {
        lanes.push((
            true,
            store.personal_lane().map_err(note_access::note_error)?,
        ));
    }
    if scope != RetrievalScope::Personal {
        if let Some(checkout) = &checkout {
            lanes.push((false, note_access::checkout_lane(&store, checkout)?));
        }
    }
    for (personal, lane) in lanes {
        let catalog = store.catalog(&lane).map_err(note_access::note_error)?;
        result.incomplete |= !catalog.complete;
        let counts = if personal {
            &mut result.personal_counts
        } else {
            &mut result.project_counts
        };
        for entry in &catalog.entries {
            match entry.note.status {
                MemoryStatus::Active => counts.active += 1,
                MemoryStatus::Archived => counts.archived += 1,
                MemoryStatus::Superseded => counts.superseded += 1,
            }
        }
        counts.overflow = catalog.entries.len().saturating_sub(2000);
        result
            .unreadable
            .extend(catalog.unreadable.iter().map(|u| UnreadableNote {
                path: u.path.to_string_lossy().into_owned(),
                reason: u.reason.clone(),
            }));
        let path = store
            .rebuild_index(&lane)
            .map_err(note_access::note_error)?;
        let text = String::from_utf8(
            lane.dir
                .read("MEMORY.md", 4 * 1024 * 1024)
                .map_err(note_access::note_error)?,
        )
        .map_err(|_| MemoryProtocolError::Internal("Generated memory index is not UTF-8".into()))?;
        let index = Some(NoteIndex {
            path: path.to_string_lossy().into_owned(),
            text,
        });
        if personal {
            result.personal_index = index;
        } else {
            result.project_index = index;
        }
    }
    Ok(result)
}
