#![allow(dead_code)]

use exec_memory_protocol::{
    CheckoutContext, MemoryCandidateRecord, MemoryDraft, MemoryProtocolError, MemoryScopeKind,
};
use exec_memoryd::db::queries_candidate::get_candidate;
use exec_memoryd::fingerprint::memory_fingerprint;
use rusqlite::{params, Connection};
use std::{
    ops::{Deref, DerefMut},
    path::Path,
    process::Command,
};
use uuid::Uuid;

/// Isolated runtime ledger and authoritative note files, cleaned up with the fixture.
pub struct TestDatabase {
    conn: Connection,
    _root: tempfile::TempDir,
}
impl Deref for TestDatabase {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.conn
    }
}
impl DerefMut for TestDatabase {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

pub fn configure(conn: &mut Connection, root: &Path) {
    exec_memoryd::db::run_runtime_migrations(conn).unwrap();
    let notes = root.join("notes");
    let recovery = root.join("recovery");
    exec_memoryd::notes::NoteStore::new(&notes, &recovery).unwrap();
    exec_memoryd::db::note_runtime::configure(conn, &notes, &recovery).unwrap();
}

pub fn configure_persisted(conn: &mut Connection) -> Result<(), MemoryProtocolError> {
    let file = conn
        .path()
        .filter(|path| !path.is_empty())
        .ok_or_else(|| MemoryProtocolError::Internal("Expected a fixture database path".into()))?;
    let root = Path::new(file).parent().unwrap().to_path_buf();
    exec_memoryd::db::run_runtime_migrations(conn)
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    let notes = root.join("notes");
    let recovery = root.join("recovery");
    exec_memoryd::notes::NoteStore::new(&notes, &recovery)
        .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    exec_memoryd::db::note_runtime::configure(conn, &notes, &recovery)
}

pub fn migrated_database() -> TestDatabase {
    let root = tempfile::tempdir().unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    configure(&mut conn, root.path());
    TestDatabase { conn, _root: root }
}

pub fn daemon_config(root: &Path) -> exec_memoryd::config::MemoryConfig {
    let mut config = exec_memoryd::config::MemoryConfig::new(root.join("memory"));
    config.db_path = root.join("exec.db");
    config.notes_root = root.join("notes");
    config.recovery_dir = root.join("recovery");
    config.home_dir = Some(root.join("home"));
    std::fs::create_dir_all(config.home_dir.as_ref().unwrap()).unwrap();
    config.ensure_directories().unwrap();
    config
}

pub fn project(conn: &Connection, name: &str) -> CheckoutContext {
    assert!(!name.is_empty() && !name.contains('/') && !name.contains('\\'));
    let (notes, _) = exec_memoryd::db::note_runtime::paths(conn).unwrap();
    let root = notes.parent().unwrap().join("projects").join(name);
    if !root.join(".git").exists() {
        std::fs::create_dir_all(&root).unwrap();
        assert!(Command::new("git")
            .args(["init", "--quiet"])
            .arg(&root)
            .status()
            .unwrap()
            .success());
    }
    let root = root.canonicalize().unwrap();
    let project_id = exec_memoryd::resolve_memory_scope(root.to_str().unwrap()).unwrap();
    exec_memoryd::projects::upsert_project(conn, &project_id, name).unwrap();
    exec_memoryd::projects::register_project_root(conn, &project_id, root.to_str().unwrap())
        .unwrap();
    CheckoutContext {
        project_id,
        root_path: root.to_string_lossy().into_owned(),
        session_id: None,
    }
}

pub fn memory_count(conn: &Connection) -> usize {
    exec_memoryd::db::note_access::all_records(conn, None, None, true)
        .unwrap()
        .len()
}

/// Seed review data without exposing a candidate-creation path in production.
pub fn seed_candidate(
    conn: &Connection,
    draft: &MemoryDraft,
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
             status, origin, confidence, content_hash, created_at, relation)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', ?9, ?10, ?11, ?12, 'new')",
        params![
            id,
            if draft.scope_kind == MemoryScopeKind::Project { "project" } else { "user_global" },
            scope_id,
            draft.title,
            draft.body(),
            draft.labels.join(" "),
            draft.applies_when,
            serde_json::to_string(&draft.refs).map_err(|error| MemoryProtocolError::Internal(error.to_string()))?,
            "scan",
            confidence,
            memory_fingerprint(&draft.title, &draft.lines),
            chrono::Utc::now().timestamp(),
        ],
    )
    .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
    get_candidate(conn, &id)
}
