#![allow(dead_code)]

use exec_memory_protocol::{
    CandidateOrigin, MemoryCandidateRecord, MemoryDraft, MemoryProtocolError, MemoryScopeKind,
};
use exec_memoryd::db::migrate::{run_migrations, MIGRATIONS};
use exec_memoryd::db::queries_candidate::get_candidate;
use exec_memoryd::fingerprint::memory_fingerprint;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub struct LegacyMemory<'a> {
    pub id: &'a str,
    pub kind: &'a str,
    pub scope_kind: &'a str,
    pub scope_id: Option<&'a str>,
    pub title: &'a str,
    pub body: &'a str,
    pub created_at: i64,
}

/// A database exactly as the released migrations left it: 0001 to 0010 applied.
pub fn database_at_0010() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(
        "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);",
    )
    .unwrap();
    for (version, sql) in MIGRATIONS.iter().filter(|(version, _)| *version <= 10) {
        conn.execute_batch(sql).unwrap();
        let checksum = format!("{:x}", Sha256::digest(sql.as_bytes()));
        conn.execute(
            "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES (?1, ?2, 0)",
            params![version, checksum],
        )
        .unwrap();
    }
    conn
}

pub fn migrated_database() -> Connection {
    let mut conn = database_at_0010();
    run_migrations(&mut conn).unwrap();
    conn
}

/// Seed review data without exposing a candidate-creation path in production.
pub fn seed_candidate(
    conn: &Connection,
    draft: &MemoryDraft,
    origin: CandidateOrigin,
    confidence: f64,
) -> Result<MemoryCandidateRecord, MemoryProtocolError> {
    let id = format!("cand_{}", Uuid::new_v4());
    let scope_id = if draft.scope_kind == MemoryScopeKind::Project {
        draft
            .scope_id
            .as_deref()
            .and_then(exec_memoryd::resolve_memory_scope)
            .or_else(|| draft.scope_id.clone())
    } else {
        draft.scope_id.clone()
    };
    conn.execute(
        "INSERT INTO memory_candidates (id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
             status, origin, confidence, content_hash, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', ?9, ?10, ?11, ?12)",
        params![
            id,
            if draft.scope_kind == MemoryScopeKind::Project { "project" } else { "user_global" },
            scope_id,
            draft.title,
            draft.body(),
            draft.labels.join(" "),
            draft.applies_when,
            serde_json::to_string(&draft.refs).map_err(|error| MemoryProtocolError::Internal(error.to_string()))?,
            if origin == CandidateOrigin::Scan { "scan" } else { "legacy" },
            confidence,
            memory_fingerprint(&draft.title, &draft.lines),
            chrono::Utc::now().timestamp(),
        ],
    )
    .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    get_candidate(conn, &id)
}

pub fn seed_legacy(conn: &Connection, memory: LegacyMemory<'_>) {
    conn.execute(
        "INSERT INTO memories (id, kind, scope_kind, scope_id, title, body, status, content_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', 'legacy', ?7, ?7)",
        params![
            memory.id,
            memory.kind,
            memory.scope_kind,
            memory.scope_id,
            memory.title,
            memory.body,
            memory.created_at,
        ],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, '')",
        params![memory.id, memory.title, memory.body],
    )
    .unwrap();
}
