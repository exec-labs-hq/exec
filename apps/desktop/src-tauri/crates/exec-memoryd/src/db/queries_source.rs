//! Source, cursor, and memory overview queries for exec.db.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::*;

pub fn upsert_source(
    conn: &mut Connection,
    harness_id: &str,
    source_kind: &str,
    root_fingerprint: &str,
    enabled: bool,
    content_level: &str,
) -> Result<String, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM sources WHERE harness_id = ?1 AND source_kind = ?2 AND root_fingerprint = ?3",
            params![harness_id, source_kind, root_fingerprint],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some(id) = existing_id {
        conn.execute(
            "UPDATE sources SET updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(id)
    } else {
        let id = format!("src_{}", Uuid::new_v4());
        conn.execute(
            "INSERT INTO sources (id, harness_id, source_kind, root_fingerprint, enabled, content_level, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![id, harness_id, source_kind, root_fingerprint, if enabled { 1 } else { 0 }, content_level, now],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Ok(id)
    }
}

#[allow(clippy::too_many_arguments)]
pub fn update_source_status(
    conn: &mut Connection,
    source_id: &str,
    status: &str,
    last_attempt_at: Option<i64>,
    last_success_at: Option<i64>,
    coverage: &str,
    diagnostic_code: Option<&str>,
    discovered_count: Option<i64>,
    imported_count: Option<i64>,
    stored_bytes: Option<i64>,
    last_checked_at: Option<i64>,
) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "INSERT INTO source_status (source_id, status, last_attempt_at, last_success_at, coverage, diagnostic_code, discovered_count, imported_count, stored_bytes, last_checked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(source_id) DO UPDATE SET
            status = excluded.status,
            last_attempt_at = COALESCE(excluded.last_attempt_at, source_status.last_attempt_at),
            last_success_at = COALESCE(excluded.last_success_at, source_status.last_success_at),
            coverage = excluded.coverage,
            diagnostic_code = excluded.diagnostic_code,
            discovered_count = COALESCE(excluded.discovered_count, source_status.discovered_count),
            imported_count = COALESCE(excluded.imported_count, source_status.imported_count),
            stored_bytes = COALESCE(excluded.stored_bytes, source_status.stored_bytes),
            last_checked_at = COALESCE(excluded.last_checked_at, source_status.last_checked_at)",
        params![source_id, status, last_attempt_at, last_success_at, coverage, diagnostic_code, discovered_count, imported_count, stored_bytes, last_checked_at],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub fn list_sources(conn: &Connection) -> Result<Vec<SourceDescriptor>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.harness_id, s.enabled, s.content_level,
                    COALESCE(st.status, 'ready'), COALESCE(st.coverage, 'complete'),
                    st.diagnostic_code, st.discovered_count, st.imported_count,
                    st.stored_bytes, st.last_checked_at
             FROM sources s
             LEFT JOIN source_status st ON s.id = st.source_id
             ORDER BY s.harness_id ASC",
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let harness_id: String = row.get(1)?;
            let enabled_int: i64 = row.get(2)?;
            let content_str: String = row.get(3)?;
            let status_str: String = row.get(4)?;
            let coverage_str: String = row.get(5)?;
            let diag: Option<String> = row.get(6)?;
            let disc: Option<i64> = row.get(7)?;
            let imp: Option<i64> = row.get(8)?;
            let bytes: Option<i64> = row.get(9)?;
            let checked_at: Option<i64> = row.get(10)?;

            let content_level = match content_str.as_str() {
                "metadata" => ContentLevel::Metadata,
                "visible_content" => ContentLevel::VisibleContent,
                _ => ContentLevel::ToolsAndOutput,
            };

            let status = match status_str.as_str() {
                "scanning" => SourceStatusKind::Scanning,
                "healthy" | "ready" => SourceStatusKind::Healthy,
                "partial" => SourceStatusKind::Partial,
                "degraded" => SourceStatusKind::Degraded,
                "unavailable" => SourceStatusKind::Unavailable,
                _ => SourceStatusKind::Idle,
            };

            let coverage = match coverage_str.as_str() {
                "complete" | "full_auto" => CoverageLevel::Complete,
                "partial" | "import_manual" => CoverageLevel::Partial,
                "metadata_only" => CoverageLevel::MetadataOnly,
                _ => CoverageLevel::Unavailable,
            };

            let adapter = exec_agent_sources::adapter_for(&harness_id);
            let display_name = adapter
                .as_ref()
                .map(|a| a.display_name().to_string())
                .unwrap_or_else(|| harness_id.clone());

            Ok(SourceDescriptor {
                id,
                harness_id,
                display_name,
                enabled: enabled_int == 1,
                content_level,
                status,
                coverage,
                diagnostic_code: diag,
                capabilities: adapter
                    .as_ref()
                    .map(|a| a.capabilities())
                    .unwrap_or_else(|| SourceCapabilities {
                        can_capture_future: false,
                        can_import_history: false,
                        can_choose_content_level: false,
                        can_refresh: false,
                        can_remove_imported_data: false,
                        can_configure_mcp: false,
                    }),
                discovered_count: disc.map(|c| c as usize),
                imported_count: imp.map(|c| c as usize),
                stored_bytes: bytes.map(|b| b as u64),
                last_checked_at: checked_at,
                mcp_tools: None,
            })
        })
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| MemoryProtocolError::Internal(e.to_string()))?);
    }
    Ok(result)
}

pub fn get_source_by_id(
    conn: &Connection,
    source_id: &str,
) -> Result<SourceDescriptor, MemoryProtocolError> {
    let sources = list_sources(conn)?;
    sources
        .into_iter()
        .find(|s| s.id == source_id)
        .ok_or_else(|| MemoryProtocolError::NotFound(format!("Source {source_id} not found")))
}

pub fn configure_source(
    conn: &mut Connection,
    source_id: &str,
    enabled: Option<bool>,
    content_level: Option<ContentLevel>,
) -> Result<SourceDescriptor, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    if let Some(en) = enabled {
        conn.execute(
            "UPDATE sources SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![if en { 1 } else { 0 }, now, source_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    }
    if let Some(cl) = content_level {
        let cl_str = match cl {
            ContentLevel::Metadata => "metadata",
            ContentLevel::VisibleContent => "visible_content",
            ContentLevel::ToolsAndOutput => "tools_and_output",
        };
        conn.execute(
            "UPDATE sources SET content_level = ?1, updated_at = ?2 WHERE id = ?3",
            params![cl_str, now, source_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    }
    get_source_by_id(conn, source_id)
}

pub fn get_source_cursor(
    conn: &Connection,
    source_id: &str,
) -> Result<Option<exec_agent_sources::SourceCursor>, MemoryProtocolError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT cursor_json FROM source_cursors WHERE source_id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    match raw {
        Some(json) => exec_agent_sources::SourceCursor::from_json(&json)
            .map(Some)
            .map_err(|e| MemoryProtocolError::Internal(e.to_string())),
        None => Ok(None),
    }
}

pub fn save_source_cursor(
    conn: &mut Connection,
    source_id: &str,
    cursor: &exec_agent_sources::SourceCursor,
) -> Result<(), MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let json = cursor
        .to_json()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    let kind = cursor.kind_str();
    conn.execute(
        "INSERT INTO source_cursors (source_id, cursor_kind, cursor_json, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(source_id) DO UPDATE SET
            cursor_kind = excluded.cursor_kind,
            cursor_json = excluded.cursor_json,
            updated_at = excluded.updated_at",
        params![source_id, kind, json, now],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub fn delete_source_data(
    conn: &mut Connection,
    source_id: &str,
) -> Result<(), MemoryProtocolError> {
    let tx = conn
        .savepoint()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    let harness_id: Option<String> = tx
        .query_row(
            "SELECT harness_id FROM sources WHERE id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some(hid) = harness_id {
        tx.execute(
            "DELETE FROM sync_queue
             WHERE subject_id IN (SELECT id FROM trajectories WHERE harness_id = ?1)",
            params![hid],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        tx.execute(
            "UPDATE memory_candidates SET source_trajectory_id = NULL
             WHERE source_trajectory_id IN (SELECT id FROM trajectories WHERE harness_id = ?1)",
            params![hid],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        tx.execute(
            "DELETE FROM trajectory_fts
             WHERE trajectory_id IN (SELECT id FROM trajectories WHERE harness_id = ?1)",
            params![hid],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        tx.execute(
            "DELETE FROM trajectories WHERE harness_id = ?1",
            params![hid],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        tx.execute(
            "DELETE FROM source_cursors WHERE source_id = ?1",
            params![source_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        tx.execute(
            "UPDATE source_status SET imported_count = 0, stored_bytes = 0 WHERE source_id = ?1",
            params![source_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    }
    tx.commit()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(())
}

pub use super::queries_overview::get_memory_overview;
