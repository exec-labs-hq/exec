//! Forward schema migrations for memory.db.

use chrono::Utc;
use rusqlite::{params, Connection, TransactionBehavior};
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const MIGRATION_0001_SQL: &str = include_str!("../../migrations/0001_initial.sql");
pub const MIGRATION_0002_SQL: &str = include_str!("../../migrations/0002_fts.sql");
pub const MIGRATION_0003_SQL: &str = include_str!("../../migrations/0003_sync_queue.sql");
pub const MIGRATION_0004_SQL: &str = include_str!("../../migrations/0004_canonical_scope.sql");
pub const MIGRATION_0005_SQL: &str =
    include_str!("../../migrations/0005_replay_trajectory_payloads.sql");
pub const MIGRATION_0006_SQL: &str =
    include_str!("../../migrations/0006_enqueue_trajectory_payload_replay.sql");
pub const MIGRATION_0007_SQL: &str =
    include_str!("../../migrations/0007_replay_trajectory_payloads_v2.sql");
pub const MIGRATION_0008_SQL: &str =
    include_str!("../../migrations/0008_replay_trajectory_event_shape.sql");
pub const MIGRATION_0009_SQL: &str =
    include_str!("../../migrations/0009_retire_low_precision_failure_candidates.sql");
pub const MIGRATION_0010_SQL: &str =
    include_str!("../../migrations/0010_retire_low_precision_failure_candidates_v2.sql");

pub const MIGRATION_0011_SQL: &str = include_str!("../../migrations/0011_memory_v2.sql");
pub const MIGRATION_0012_SQL: &str =
    include_str!("../../migrations/0012_memory_fingerprint_unique.sql");
pub const MIGRATION_0013_SQL: &str = include_str!("../../migrations/0013_judge_and_settings.sql");
pub const MIGRATION_0014_SQL: &str = include_str!("../../migrations/0014_search_v2.sql");
pub const MIGRATION_0015_SQL: &str = include_str!("../../migrations/0015_curation.sql");
pub const MIGRATION_0016_SQL: &str =
    include_str!("../../migrations/0016_curation_report_token.sql");
pub const MIGRATION_0017_SQL: &str = include_str!("../../migrations/0017_project_scope_guard.sql");
pub const MIGRATION_0018_SQL: &str = include_str!("../../migrations/0018_person_feedback.sql");
pub const MIGRATION_0019_SQL: &str =
    include_str!("../../migrations/0019_retire_legacy_failure_log_candidates.sql");

pub static MIGRATIONS: &[(u32, &str)] = &[
    (1, MIGRATION_0001_SQL),
    (2, MIGRATION_0002_SQL),
    (3, MIGRATION_0003_SQL),
    (4, MIGRATION_0004_SQL),
    (5, MIGRATION_0005_SQL),
    (6, MIGRATION_0006_SQL),
    (7, MIGRATION_0007_SQL),
    (8, MIGRATION_0008_SQL),
    (9, MIGRATION_0009_SQL),
    (10, MIGRATION_0010_SQL),
    (11, MIGRATION_0011_SQL),
    (12, MIGRATION_0012_SQL),
    (13, MIGRATION_0013_SQL),
    (14, MIGRATION_0014_SQL),
    (15, MIGRATION_0015_SQL),
    (16, MIGRATION_0016_SQL),
    (17, MIGRATION_0017_SQL),
    (18, MIGRATION_0018_SQL),
    (19, MIGRATION_0019_SQL),
];

#[derive(Error, Debug)]
pub enum MigrationError {
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Migration {0} checksum mismatch: expected {1}, found {2}")]
    ChecksumMismatch(u32, String, String),

    #[error("Database schema version {0} is newer than supported version {1}")]
    NewerSchema(u32, u32),
}

fn compute_checksum(sql: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(sql.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Runs all forward migrations against the SQLite connection.
pub fn run_migrations(conn: &mut Connection) -> Result<(), MigrationError> {
    // Ensure migrations ledger table exists
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations(
          version INTEGER PRIMARY KEY,
          checksum TEXT NOT NULL,
          applied_at INTEGER NOT NULL
        );",
    )?;

    let current_version: u32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let latest_known = MIGRATIONS.last().map(|(v, _)| *v).unwrap_or(0);
    if current_version > latest_known {
        return Err(MigrationError::NewerSchema(current_version, latest_known));
    }

    for (version, sql) in MIGRATIONS {
        if *version <= current_version {
            // Verify existing checksum
            let expected_checksum = compute_checksum(sql);
            let existing_checksum: Option<String> = conn
                .query_row(
                    "SELECT checksum FROM schema_migrations WHERE version = ?1",
                    params![version],
                    |r| r.get(0),
                )
                .ok();

            if let Some(existing) = existing_checksum {
                if existing != expected_checksum {
                    return Err(MigrationError::ChecksumMismatch(
                        *version,
                        expected_checksum,
                        existing,
                    ));
                }
            }
            continue;
        }

        let checksum = compute_checksum(sql);
        let now = Utc::now().timestamp();

        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations(version, checksum, applied_at) VALUES(?1, ?2, ?3)",
            params![version, checksum, now],
        )?;
        tx.commit()?;
    }

    migrate_legacy_scopes(conn)?;
    super::backfill_v2::backfill_memory_v2(conn)?;

    Ok(())
}

/// Migrates any legacy path-scoped rows in trajectories, memories, and candidates to
/// canonical opaque scope IDs, while recording the mapping in memory_scope_aliases so
/// imported legacy rows remain visible under both new and old IDs.
pub fn migrate_legacy_scopes(conn: &mut Connection) -> Result<(), MigrationError> {
    let now = Utc::now().timestamp();
    // 1. Check distinct project_id from trajectories
    let mut stmt = conn.prepare(
        "SELECT DISTINCT project_id FROM trajectories WHERE project_id IS NOT NULL AND project_id NOT LIKE 'proj_%'",
    )?;
    let legacy_proj_ids: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();

    for legacy in legacy_proj_ids {
        if let Some(canonical) = crate::scope::resolve_memory_scope(&legacy) {
            conn.execute(
                "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at) VALUES (?1, ?2, ?3)",
                params![&legacy, &canonical, now],
            )?;
            conn.execute(
                "UPDATE trajectories SET project_id = ?1 WHERE project_id = ?2",
                params![&canonical, &legacy],
            )?;
        }
    }

    // 2. Check distinct scope_id from memories
    let mut stmt = conn.prepare(
        "SELECT DISTINCT scope_id FROM memories WHERE scope_kind = 'project' AND scope_id IS NOT NULL AND scope_id NOT LIKE 'proj_%'",
    )?;
    let legacy_mem_scopes: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();

    for legacy in legacy_mem_scopes {
        if let Some(canonical) = crate::scope::resolve_memory_scope(&legacy) {
            conn.execute(
                "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at) VALUES (?1, ?2, ?3)",
                params![&legacy, &canonical, now],
            )?;
            conn.execute(
                "UPDATE memories SET scope_id = ?1 WHERE scope_kind = 'project' AND scope_id = ?2",
                params![&canonical, &legacy],
            )?;
        }
    }

    // 3. Check distinct scope_id from memory_candidates
    let mut stmt = conn.prepare(
        "SELECT DISTINCT scope_id FROM memory_candidates WHERE scope_kind = 'project' AND scope_id IS NOT NULL AND scope_id NOT LIKE 'proj_%'",
    )?;
    let legacy_cand_scopes: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .filter_map(|r| r.ok())
        .collect();

    for legacy in legacy_cand_scopes {
        if let Some(canonical) = crate::scope::resolve_memory_scope(&legacy) {
            conn.execute(
                "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at) VALUES (?1, ?2, ?3)",
                params![&legacy, &canonical, now],
            )?;
            conn.execute(
                "UPDATE memory_candidates SET scope_id = ?1 WHERE scope_kind = 'project' AND scope_id = ?2",
                params![&canonical, &legacy],
            )?;
        }
    }

    Ok(())
}
