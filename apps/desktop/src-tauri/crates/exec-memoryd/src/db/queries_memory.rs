//! Creating, editing and reading memories in memory.db.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    Actor, EventAction, MemoryDraft, MemoryRecord, MemoryScopeKind, RawDraft, Via,
};

use super::queries_events::insert_event;
use super::queries_memory_state::{map_memory_row, read_memory, MEMORY_SELECT};
use crate::fingerprint::memory_fingerprint;

pub use super::queries_memory_state::parse_scope;

fn internal(e: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(e.to_string())
}

/// The stored spelling of a scope kind.
pub fn scope_str(kind: MemoryScopeKind) -> &'static str {
    match kind {
        MemoryScopeKind::Project => "project",
        MemoryScopeKind::UserGlobal => "user_global",
    }
}

/// Search words stored beside a memory: its labels, `applies_when`, and reference names.
pub fn search_tokens(labels: &[String], applies_when: Option<&str>, refs: &[String]) -> String {
    let mut parts: Vec<String> = labels.to_vec();
    if let Some(when) = applies_when {
        parts.push(when.to_string());
    }
    parts.extend(
        refs.iter()
            .map(|r| r.rsplit('/').next().unwrap_or(r).to_string()),
    );
    parts.join(" ")
}

/// Canonical project scope for a draft. Records a legacy alias when the id was a path.
fn resolve_scope(
    tx: &Connection,
    kind: MemoryScopeKind,
    scope_id: Option<&str>,
    now: i64,
) -> Option<String> {
    if kind != MemoryScopeKind::Project {
        return scope_id.map(str::to_string);
    }
    let resolved = scope_id.and_then(crate::scope::resolve_memory_scope);
    if let (Some(orig), Some(canon)) = (scope_id, &resolved) {
        if orig != canon {
            let _ = tx.execute(
                "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at) VALUES (?1, ?2, ?3)",
                params![orig, canon, now],
            );
        }
    }
    resolved.or_else(|| scope_id.map(str::to_string))
}

fn constraint(e: rusqlite::Error) -> MemoryProtocolError {
    match &e {
        rusqlite::Error::SqliteFailure(f, _)
            if f.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            MemoryProtocolError::InvalidRequest(
                "A memory with the same content already exists in this scope".into(),
            )
        }
        _ => internal(e),
    }
}

/// Create an active memory, its search row and its `created` event in one transaction.
pub fn insert_memory(
    conn: &mut Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    detail: Option<&serde_json::Value>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let memory = insert_memory_in_transaction(&tx, draft, actor, via, detail)?;
    tx.commit().map_err(internal)?;
    Ok(memory)
}

/// Create a memory as part of a larger caller-owned state transition.
pub(crate) fn insert_memory_in_transaction(
    tx: &Transaction<'_>,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    detail: Option<&serde_json::Value>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let id = format!("mem_{}", Uuid::new_v4());
    let now = Utc::now().timestamp();
    let fingerprint = memory_fingerprint(&draft.title, &draft.lines);
    let scope_id = resolve_scope(tx, draft.scope_kind, draft.scope_id.as_deref(), now);
    if draft.scope_kind == MemoryScopeKind::Project {
        if let Some(project_id) = scope_id.as_deref() {
            crate::projects::upsert_project(
                tx,
                project_id,
                &crate::projects::display_name_from_workspace(draft.scope_id.as_deref()),
            )?;
        }
    }
    let body = draft.body();

    tx.execute(
        "INSERT INTO memories (id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
                               fingerprint, status, content_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'active', ?9, ?10, ?10)",
        params![
            id,
            scope_str(draft.scope_kind),
            scope_id,
            draft.title,
            body,
            draft.labels.join(" "),
            draft.applies_when,
            serde_json::to_string(&draft.refs).map_err(internal)?,
            fingerprint,
            now
        ],
    )
    .map_err(constraint)?;
    tx.execute(
        "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, ?4)",
        params![
            id,
            draft.title,
            body,
            search_tokens(&draft.labels, draft.applies_when.as_deref(), &draft.refs)
        ],
    )
    .map_err(internal)?;
    insert_event(tx, &id, EventAction::Created, actor, via, detail)?;
    read_memory(tx, &id)
}

/// Convenience for callers with plain text: the body is split into lines and tidied.
pub fn insert_memory_text(
    conn: &mut Connection,
    scope_kind: MemoryScopeKind,
    scope_id: Option<&str>,
    title: &str,
    body: &str,
    labels: &[&str],
) -> Result<MemoryRecord, MemoryProtocolError> {
    let draft = MemoryDraft::tidy(RawDraft {
        title: title.to_string(),
        lines: body.lines().map(str::to_string).collect(),
        labels: labels.iter().map(|l| l.to_string()).collect(),
        applies_when: None,
        refs: vec![],
        scope_kind,
        scope_id: scope_id.map(str::to_string),
    })
    .map_err(MemoryProtocolError::InvalidRequest)?;
    insert_memory(conn, &draft, &Actor::user(), Via::Ui, None)
}

/// Edit an active memory. The edit is tidied and fingerprinted like a new memory, and
/// refused when it would equal another live memory in the same scope.
pub fn update_memory(
    conn: &mut Connection,
    memory_id: &str,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let fingerprint = memory_fingerprint(&draft.title, &draft.lines);
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let scope_id = resolve_scope(&tx, draft.scope_kind, draft.scope_id.as_deref(), now);
    if draft.scope_kind == MemoryScopeKind::Project {
        if let Some(project_id) = scope_id.as_deref() {
            crate::projects::upsert_project(
                &tx,
                project_id,
                &crate::projects::display_name_from_workspace(draft.scope_id.as_deref()),
            )?;
        }
    }
    let body = draft.body();

    let clash: Option<String> = tx
        .query_row(
            "SELECT id FROM memories WHERE scope_kind = ?1 AND COALESCE(scope_id, '') = COALESCE(?2, '')
               AND fingerprint = ?3 AND status IN ('active','archived') AND id != ?4 LIMIT 1",
            params![scope_str(draft.scope_kind), scope_id, fingerprint, memory_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(internal)?;
    if clash.is_some() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Another memory already says this".into(),
        ));
    }

    let updated = tx
        .execute(
            "UPDATE memories SET title = ?1, body = ?2, labels = ?3, applies_when = ?4, refs_json = ?5,
                    scope_kind = ?6, scope_id = ?7, fingerprint = ?8, content_hash = ?8,
                    revision = revision + 1, updated_at = ?9
             WHERE id = ?10 AND status = 'active'",
            params![
                draft.title,
                body,
                draft.labels.join(" "),
                draft.applies_when,
                serde_json::to_string(&draft.refs).map_err(internal)?,
                scope_str(draft.scope_kind),
                scope_id,
                fingerprint,
                now,
                memory_id
            ],
        )
        .map_err(constraint)?;
    if updated == 0 {
        return Err(MemoryProtocolError::NotFound(format!(
            "Active memory {memory_id} not found"
        )));
    }
    tx.execute(
        "DELETE FROM memory_fts WHERE memory_id = ?1",
        params![memory_id],
    )
    .map_err(internal)?;
    tx.execute(
        "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, ?4)",
        params![
            memory_id,
            draft.title,
            body,
            search_tokens(&draft.labels, draft.applies_when.as_deref(), &draft.refs)
        ],
    )
    .map_err(internal)?;
    insert_event(&tx, memory_id, EventAction::Edited, actor, via, None)?;
    tx.commit().map_err(internal)?;
    read_memory(conn, memory_id)
}

/// One memory visible to a project: its own project scope, aliases, and global memories.
pub fn get_memory(
    conn: &Connection,
    memory_id: &str,
    project_id: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let canon = project_id.and_then(crate::scope::resolve_memory_scope);
    let target = canon.as_deref().or(project_id);
    let found = match target {
        Some(pid) => conn.query_row(
            &format!(
                "{MEMORY_SELECT} WHERE m.id = ?1 AND (m.scope_kind IN ('user_global', 'userglobal') OR (m.scope_kind = 'project'
                   AND (m.scope_id = ?2 OR m.scope_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?2)
                        OR m.scope_id IN (SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?2))))"
            ),
            params![memory_id, pid],
            map_memory_row,
        ),
        None => conn.query_row(
            &format!("{MEMORY_SELECT} WHERE m.id = ?1 AND m.scope_kind IN ('user_global', 'userglobal')"),
            params![memory_id],
            map_memory_row,
        ),
    };
    found
        .optional()
        .map_err(internal)?
        .ok_or_else(|| MemoryProtocolError::NotFound(format!("Memory {memory_id} not found")))
}
