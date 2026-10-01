//! Fills fingerprints and search tokens for memories that predate 0011.
//!
//! Runs after the migrations on every start, and is idempotent. The unique index
//! from 0012 already exists, so a duplicate is resolved before its fingerprint is
//! written: the older memory stays active and the newer one is superseded.

use rusqlite::{params, Connection, OptionalExtension};

use super::migrate::MigrationError;
use super::queries_memory::search_tokens;
use super::queries_memory_state::split_labels;
use crate::fingerprint::memory_fingerprint;

const BATCH: usize = 200;

type LegacyMemoryRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    String,
    Option<String>,
    String,
);

pub fn backfill_memory_v2(conn: &mut Connection) -> Result<(), MigrationError> {
    loop {
        let rows: Vec<LegacyMemoryRow> = {
            let mut stmt = conn.prepare(
                "SELECT id, scope_kind, scope_id, title, body, labels, applies_when, refs_json
                 FROM memories WHERE fingerprint IS NULL AND status IN ('active','archived')
                 ORDER BY created_at ASC, id ASC LIMIT ?1",
            )?;
            let mapped = stmt.query_map(params![BATCH as i64], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            })?;
            mapped.collect::<Result<_, _>>()?
        };
        if rows.is_empty() {
            return Ok(());
        }
        let tx = conn.transaction()?;
        for (id, scope_kind, scope_id, title, body, labels, applies_when, refs_json) in rows {
            let lines: Vec<String> = body
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string)
                .collect();
            let fingerprint = memory_fingerprint(&title, &lines);
            let twin: Option<String> = tx
                .query_row(
                    "SELECT id FROM memories WHERE scope_kind = ?1 AND COALESCE(scope_id, '') = COALESCE(?2, '')
                       AND fingerprint = ?3 AND status IN ('active','archived') AND id != ?4 LIMIT 1",
                    params![scope_kind, scope_id, fingerprint, id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(twin) = twin {
                tx.execute(
                    "UPDATE memories SET status = 'superseded', superseded_by = ?1 WHERE id = ?2",
                    params![twin, id],
                )?;
                tx.execute("DELETE FROM memory_fts WHERE memory_id = ?1", params![id])?;
                continue;
            }
            tx.execute(
                "UPDATE memories SET fingerprint = ?1, content_hash = ?1 WHERE id = ?2",
                params![fingerprint, id],
            )?;
            let refs: Vec<String> = serde_json::from_str(&refs_json).unwrap_or_default();
            let tokens = search_tokens(&split_labels(&labels), applies_when.as_deref(), &refs);
            tx.execute("DELETE FROM memory_fts WHERE memory_id = ?1", params![id])?;
            let status: String = tx.query_row(
                "SELECT status FROM memories WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if status == "active" {
                tx.execute(
                    "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, ?4)",
                    params![id, title, body, tokens],
                )?;
            }
        }
        tx.commit()?;
    }
}
