//! Resolve notes through verified runtime configuration and the project registry.

pub use super::note_hydrate::hydrate_record;
use super::note_runtime::{internal, paths};
pub const NO_PROJECT: &str = "No usable project checkout is available";
use crate::notes::{Lane, NoteError, NoteRead, NoteStore};
use exec_memory_protocol::{
    CheckoutContext, MemoryProtocolError, MemoryRecord, MemoryScopeKind, NoteReadRef,
};
use rusqlite::{Connection, OptionalExtension};
use std::{collections::BTreeMap, path::Path, sync::Arc};

pub fn note_error(error: NoteError) -> MemoryProtocolError {
    match error {
        NoteError::Conflict { .. } => MemoryProtocolError::Conflict(error.to_string()),
        NoteError::Invalid(message) => MemoryProtocolError::InvalidRequest(message),
        NoteError::Unsupported => MemoryProtocolError::UnsupportedOperation(
            "Safe memory publication is unavailable on this filesystem".into(),
        ),
        NoteError::Limit => {
            MemoryProtocolError::StorageQuotaExceeded("Memory resource limit reached".into())
        }
        _ => internal(error),
    }
}

pub fn store(conn: &Connection) -> Result<Arc<NoteStore>, MemoryProtocolError> {
    let (notes, recovery) = paths(conn)?;
    NoteStore::shared(&notes, &recovery).map_err(note_error)
}

pub fn roots(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<Vec<(String, String)>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT project_id,root_path FROM memory_project_roots
        WHERE (?1 IS NULL OR project_id=?1) ORDER BY last_seen_at DESC,root_path ASC",
        )
        .map_err(internal)?;
    let rows = stmt
        .query_map([project_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(internal)?;
    rows.collect::<Result<_, _>>().map_err(internal)
}

pub fn checkout_lane(
    store: &NoteStore,
    checkout: &CheckoutContext,
) -> Result<Lane, MemoryProtocolError> {
    let root =
        crate::scope::validated_checkout(&checkout.project_id, Path::new(&checkout.root_path))
            .ok_or_else(|| {
                MemoryProtocolError::Unauthorized("The project checkout changed".into())
            })?;
    if crate::scope::resolve_memory_scope(root.to_str().unwrap_or_default()).as_deref()
        != Some(&checkout.project_id)
    {
        return Err(MemoryProtocolError::Unauthorized(
            "The project checkout changed".into(),
        ));
    }
    store.project_lane(&root).map_err(|error| match error {
        // This lookup touches only the saved project target. A checkout can
        // stay valid while its memory directory becomes unavailable; preserve
        // the operation as a conflict rather than blocking unrelated recovery.
        NoteError::Io(_) | NoteError::Invalid(_) => MemoryProtocolError::Conflict(
            "The project memory directory changed or became unavailable".into(),
        ),
        error => note_error(error),
    })
}

pub fn lanes(
    conn: &Connection,
    project_id: Option<&str>,
    checkout: Option<&CheckoutContext>,
    include_global: bool,
) -> Result<Vec<(Option<String>, Lane)>, MemoryProtocolError> {
    let store = store(conn)?;
    let mut lanes = Vec::new();
    if include_global {
        lanes.push((None, store.personal_lane().map_err(note_error)?));
    }
    if let Some(context) = checkout {
        if project_id.is_some_and(|id| id != context.project_id) {
            return Err(MemoryProtocolError::Unauthorized(
                "Memory is outside the bound project".into(),
            ));
        }
        lanes.push((
            Some(context.project_id.clone()),
            checkout_lane(&store, context)?,
        ));
    } else {
        for (id, path) in roots(conn, project_id)? {
            let context = CheckoutContext {
                project_id: id.clone(),
                root_path: path,
                session_id: None,
            };
            if let Ok(lane) = checkout_lane(&store, &context) {
                lanes.push((Some(id), lane));
            }
        }
    }
    Ok(lanes)
}

pub fn record(
    conn: &Connection,
    read: &NoteRead,
    scope_id: Option<String>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let mut record = read.note.to_record(scope_id);
    record.path = Some(read.path.to_string_lossy().into_owned());
    record.read_ref = Some(read.read_ref.clone());
    let usage:Option<(u32,u32,u32,Option<i64>)>=conn.query_row(
        "SELECT helpful_count,harmful_count,confirmed_count,last_used_at FROM memory_usage WHERE memory_id=?1",
        [&record.id], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(internal)?;
    if let Some((helpful, harmful, confirmed, used)) = usage {
        record.helpful_count = helpful;
        record.harmful_count = harmful;
        record.confirmed_count = confirmed;
        record.last_used_at = used;
    }
    Ok(record)
}

pub fn all_records(
    conn: &Connection,
    project_id: Option<&str>,
    checkout: Option<&CheckoutContext>,
    include_global: bool,
) -> Result<Vec<MemoryRecord>, MemoryProtocolError> {
    let store = store(conn)?;
    let mut union = BTreeMap::<String, MemoryRecord>::new();
    for (scope_id, lane) in lanes(conn, project_id, checkout, include_global)? {
        for next in lane_records(conn, &store, &lane, scope_id)? {
            let wins = union.get(&next.id).is_none_or(|old| {
                (next.revision, next.updated_at) > (old.revision, old.updated_at)
                    || ((next.revision, next.updated_at) == (old.revision, old.updated_at)
                        && next.path < old.path)
            });
            if wins {
                union.insert(next.id.clone(), next);
            }
        }
    }
    Ok(union.into_values().collect())
}

pub fn lane_records(
    conn: &Connection,
    store: &NoteStore,
    lane: &Lane,
    scope_id: Option<String>,
) -> Result<Vec<MemoryRecord>, MemoryProtocolError> {
    let catalog = store.catalog(lane).map_err(note_error)?;
    let ids = catalog
        .entries
        .iter()
        .map(|entry| entry.note.id.as_str())
        .collect::<Vec<_>>();
    let usage = super::note_usage::load(conn, &ids)?;
    let mut records = vec![];
    for read in store
        .snapshot_catalog_entries(lane, &catalog.entries)
        .map_err(note_error)?
    {
        let mut next = read.note.to_record(scope_id.clone());
        next.path = Some(read.path.to_string_lossy().into_owned());
        next.read_ref = Some(read.read_ref);
        if let Some(counts) = usage.get(&next.id) {
            super::note_usage::apply(&mut next, *counts);
        }
        records.push(next);
    }
    Ok(records)
}

pub fn require_complete(
    conn: &Connection,
    project_id: Option<&str>,
    checkout: Option<&CheckoutContext>,
    include_global: bool,
) -> Result<(), MemoryProtocolError> {
    let store = store(conn)?;
    let candidates = if project_id.is_none() && checkout.is_none() && include_global {
        vec![(None, store.personal_lane().map_err(note_error)?)]
    } else {
        lanes(conn, project_id, checkout, include_global)?
    };
    for (_, lane) in candidates {
        let catalog = store.catalog(&lane).map_err(note_error)?;
        if !catalog.complete || !catalog.unreadable.is_empty() {
            return Err(MemoryProtocolError::Conflict(
                "Memory catalog is incomplete".into(),
            ));
        }
    }
    Ok(())
}

pub fn write_lane(
    conn: &Connection,
    kind: MemoryScopeKind,
    scope_id: Option<&str>,
    checkout: Option<&CheckoutContext>,
) -> Result<Lane, MemoryProtocolError> {
    let store = store(conn)?;
    if kind == MemoryScopeKind::UserGlobal {
        return store.personal_lane().map_err(note_error);
    }
    if let Some(context) = checkout {
        if scope_id != Some(context.project_id.as_str()) {
            return Err(MemoryProtocolError::Unauthorized(
                "Memory is outside the bound project".into(),
            ));
        }
        return checkout_lane(&store, context);
    }
    lanes(conn, scope_id, None, false)?
        .into_iter()
        .next()
        .map(|(_, lane)| lane)
        .ok_or_else(|| MemoryProtocolError::InvalidRequest(NO_PROJECT.into()))
}

pub fn pinned(
    conn: &Connection,
    read_ref: &NoteReadRef,
) -> Result<(Arc<NoteStore>, Lane, NoteRead), MemoryProtocolError> {
    let store = store(conn)?;
    let (lane, read) = store.resolve_read(read_ref).map_err(note_error)?;
    Ok((store, lane, read))
}
