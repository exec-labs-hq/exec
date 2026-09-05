//! Payload-free transcript integrity inspection.
//!
//! This module reports only counts, byte totals, and timings. It never returns
//! item text, metadata, native identifiers, paths, or artifact digests.

use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;
use std::time::Instant;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::artifacts::ArtifactStore;
use super::{db_error, migrations, Store};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TranscriptIntegrityReport {
    pub healthy: bool,
    pub duration_ms: u64,
    pub database: DatabaseIntegrity,
    pub artifacts: ArtifactIntegrity,
    pub staging: StagingIntegrity,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DatabaseIntegrity {
    pub schema_current: bool,
    pub quick_check_failures: u64,
    pub foreign_key_violations: u64,
    pub sequence_conflicts: u64,
    pub last_sequence_mismatches: u64,
    pub canonical_identity_violations: u64,
    pub revision_violations: u64,
    pub output_disposition_mismatches: u64,
    pub content_block_violations: u64,
    pub incomplete_turns: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ArtifactIntegrity {
    pub objects: u64,
    pub referenced_objects: u64,
    pub bytes: u64,
    pub missing_files: u64,
    pub size_mismatches: u64,
    pub digest_mismatches: u64,
    pub path_mismatches: u64,
    pub files_without_rows: u64,
    pub broken_references: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StagingIntegrity {
    pub active_ingests: u64,
    pub expired_ingests: u64,
    pub missing_files: u64,
    pub orphan_files: u64,
    pub old_orphan_files: u64,
}

struct ArtifactRecord {
    conversation_id: String,
    sha256: String,
    byte_count: u64,
    storage_path: PathBuf,
}

struct DatabaseSnapshot {
    database: DatabaseIntegrity,
    artifacts: Vec<ArtifactRecord>,
    referenced_objects: u64,
    broken_references: u64,
    active_ingests: u64,
    expired_ingests: u64,
    staging_names: HashSet<String>,
}

impl Store {
    pub(crate) fn transcript_integrity_report(
        &self,
        artifacts: &ArtifactStore,
        now: i64,
    ) -> Result<TranscriptIntegrityReport, String> {
        let started = Instant::now();
        let database_path = {
            let connection = self
                .connection
                .lock()
                .map_err(|_| "workspace store lock poisoned".to_string())?;
            connection.path().map(PathBuf::from)
        };
        let snapshot = if let Some(path) = database_path {
            let connection = Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(db_error)?;
            connection
                .busy_timeout(std::time::Duration::from_secs(5))
                .map_err(db_error)?;
            database_snapshot(&connection, now)?
        } else {
            let connection = self
                .connection
                .lock()
                .map_err(|_| "workspace store lock poisoned".to_string())?;
            database_snapshot(&connection, now)?
        };
        let artifact_report = inspect_artifacts(
            artifacts,
            snapshot.artifacts,
            snapshot.referenced_objects,
            snapshot.broken_references,
        );
        let staging_report = inspect_staging(
            artifacts,
            snapshot.active_ingests,
            snapshot.expired_ingests,
            &snapshot.staging_names,
            now,
        )?;
        let healthy = database_healthy(&snapshot.database)
            && artifact_healthy(&artifact_report)
            && staging_healthy(&staging_report);
        Ok(TranscriptIntegrityReport {
            healthy,
            duration_ms: started.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
            database: snapshot.database,
            artifacts: artifact_report,
            staging: staging_report,
        })
    }
}

fn database_snapshot(connection: &Connection, now: i64) -> Result<DatabaseSnapshot, String> {
    let quick_check_failures = connection
        .prepare("PRAGMA quick_check")
        .map_err(db_error)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?
        .into_iter()
        .filter(|result| result != "ok")
        .count() as u64;
    let schema_version = scalar(
        connection,
        "SELECT COALESCE(MAX(version),0) FROM schema_migrations",
    )?;
    let database = DatabaseIntegrity {
        schema_current: i64::try_from(schema_version).ok() == Some(migrations::latest_version()),
        quick_check_failures,
        foreign_key_violations: scalar(
            connection,
            "SELECT COUNT(*) FROM pragma_foreign_key_check",
        )?,
        sequence_conflicts: scalar(
            connection,
            "SELECT COUNT(*) FROM (SELECT 1 FROM conversation_items GROUP BY conversation_id,sequence HAVING COUNT(*)>1)",
        )?,
        last_sequence_mismatches: scalar(
            connection,
            "SELECT COUNT(*) FROM conversations AS conversation WHERE conversation.last_sequence <> COALESCE((SELECT MAX(item.sequence) FROM conversation_items AS item WHERE item.conversation_id=conversation.id),0)",
        )?,
        canonical_identity_violations: scalar(
            connection,
            "SELECT COUNT(*) FROM conversation_item_identities AS identity LEFT JOIN conversation_items AS item ON item.id=identity.conversation_item_id WHERE item.id IS NULL OR item.conversation_id<>identity.conversation_id",
        )?,
        revision_violations: scalar(
            connection,
            "SELECT (SELECT COUNT(*) FROM conversation_items WHERE revision<0) + (SELECT COUNT(*) FROM conversation_item_content_blocks WHERE revision<0)",
        )?,
        output_disposition_mismatches: output_disposition_mismatches(connection)?,
        content_block_violations: scalar(
            connection,
            "SELECT COUNT(*) FROM conversation_item_content_blocks AS block LEFT JOIN conversation_items AS item ON item.id=block.conversation_item_id LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id WHERE item.id IS NULL OR item.user_id<>block.user_id OR (artifact.id IS NOT NULL AND artifact.user_id<>block.user_id) OR (block.storage_kind='artifact' AND ((block.inline_text IS NOT NULL)+(block.inline_json IS NOT NULL)+(block.reference_json IS NOT NULL)>0 OR (block.artifact_id IS NULL AND block.pending_artifact_stream_key IS NULL))) OR (block.storage_kind<>'artifact' AND (block.pending_artifact_stream_key IS NOT NULL OR ((block.inline_text IS NOT NULL)+(block.inline_json IS NOT NULL)+(block.reference_json IS NOT NULL)+(block.artifact_id IS NOT NULL))<>1)) OR (block.complete=1 AND block.content_sha256 IS NULL)",
        )?,
        incomplete_turns: scalar(
            connection,
            "SELECT COUNT(*) FROM conversation_turns WHERE integrity_state='incomplete' OR output_disposition IN ('partial','missing')",
        )?,
    };

    let mut statement = connection
        .prepare(
            "SELECT conversation_id,sha256,byte_count,storage_path FROM artifact_objects WHERE deleted_at IS NULL",
        )
        .map_err(db_error)?;
    let artifacts = statement
        .query_map([], |row| {
            let byte_count: i64 = row.get(2)?;
            Ok(ArtifactRecord {
                conversation_id: row.get(0)?,
                sha256: row.get(1)?,
                byte_count: byte_count.try_into().unwrap_or(u64::MAX),
                storage_path: PathBuf::from(row.get::<_, String>(3)?),
            })
        })
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    drop(statement);
    let referenced_objects = scalar(
        connection,
        "SELECT COUNT(*) FROM artifact_objects WHERE id IN (SELECT artifact_id FROM conversation_item_content_blocks WHERE artifact_id IS NOT NULL UNION SELECT artifact_id FROM conversation_item_artifacts UNION SELECT patch_artifact_id FROM turn_execution_evidence WHERE patch_artifact_id IS NOT NULL UNION SELECT verification_artifact_id FROM turn_execution_evidence WHERE verification_artifact_id IS NOT NULL)",
    )?;
    let broken_references = scalar(
        connection,
        "SELECT (SELECT COUNT(*) FROM conversation_item_content_blocks AS block LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id WHERE block.storage_kind='artifact' AND block.artifact_id IS NOT NULL AND (artifact.id IS NULL OR artifact.deleted_at IS NOT NULL)) + (SELECT COUNT(*) FROM conversation_item_artifacts AS link LEFT JOIN artifact_objects AS artifact ON artifact.id=link.artifact_id WHERE artifact.id IS NULL OR artifact.deleted_at IS NOT NULL) + (SELECT COUNT(*) FROM turn_execution_evidence AS evidence LEFT JOIN artifact_objects AS patch ON patch.id=evidence.patch_artifact_id LEFT JOIN artifact_objects AS verification ON verification.id=evidence.verification_artifact_id WHERE (evidence.patch_artifact_id IS NOT NULL AND (patch.id IS NULL OR patch.deleted_at IS NOT NULL)) OR (evidence.verification_artifact_id IS NOT NULL AND (verification.id IS NULL OR verification.deleted_at IS NOT NULL)))",
    )?;
    let active_ingests = scalar(
        connection,
        "SELECT COUNT(*) FROM artifact_ingests WHERE status IN ('open','finalizing')",
    )?;
    let expired_ingests = connection
        .query_row(
            "SELECT COUNT(*) FROM artifact_ingests WHERE status IN ('open','finalizing') AND expires_at<=?1",
            [now],
            |row| row.get::<_, u64>(0),
        )
        .map_err(db_error)?;
    let staging_names = connection
        .prepare("SELECT staging_name FROM artifact_ingests WHERE status IN ('open','finalizing')")
        .map_err(db_error)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error)?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(db_error)?;
    Ok(DatabaseSnapshot {
        database,
        artifacts,
        referenced_objects,
        broken_references,
        active_ingests,
        expired_ingests,
        staging_names,
    })
}

fn output_disposition_mismatches(connection: &Connection) -> Result<u64, String> {
    scalar(
        connection,
        "WITH assistant AS (SELECT item.turn_id,MAX(CASE WHEN item.normalized_status NOT IN ('completed','succeeded') OR EXISTS(SELECT 1 FROM conversation_item_content_blocks AS block LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id WHERE block.conversation_item_id=item.id AND (block.complete=0 OR block.pending_artifact_stream_key IS NOT NULL OR (block.storage_kind='artifact' AND block.artifact_id IS NOT NULL AND (artifact.id IS NULL OR artifact.deleted_at IS NOT NULL))) THEN 1 ELSE 0 END) AS incomplete,MAX(CASE WHEN (COALESCE(length(item.text_content),0)>0 OR EXISTS(SELECT 1 FROM conversation_item_content_blocks AS block WHERE block.conversation_item_id=item.id AND block.storage_kind<>'reference' AND COALESCE(block.byte_count,0)>0)) AND (item.normalized_status NOT IN ('completed','succeeded') OR EXISTS(SELECT 1 FROM conversation_item_content_blocks AS block LEFT JOIN artifact_objects AS artifact ON artifact.id=block.artifact_id WHERE block.conversation_item_id=item.id AND (block.complete=0 OR block.pending_artifact_stream_key IS NOT NULL OR (block.storage_kind='artifact' AND block.artifact_id IS NOT NULL AND (artifact.id IS NULL OR artifact.deleted_at IS NOT NULL)))) THEN 1 ELSE 0 END) AS incomplete_usable,MAX(CASE WHEN item.recovered=1 AND (COALESCE(length(item.text_content),0)>0 OR EXISTS(SELECT 1 FROM conversation_item_content_blocks AS block WHERE block.conversation_item_id=item.id AND block.storage_kind<>'reference' AND COALESCE(block.byte_count,0)>0)) THEN 1 ELSE 0 END) AS recovered_usable,MAX(CASE WHEN item.recovered=0 AND (COALESCE(length(item.text_content),0)>0 OR EXISTS(SELECT 1 FROM conversation_item_content_blocks AS block WHERE block.conversation_item_id=item.id AND block.storage_kind<>'reference' AND COALESCE(block.byte_count,0)>0)) THEN 1 ELSE 0 END) AS normal_usable FROM conversation_items AS item WHERE item.kind='assistant_message' AND item.deleted_at IS NULL GROUP BY item.turn_id), derived AS (SELECT turn.id,CASE WHEN COALESCE(assistant.incomplete,0)=1 THEN CASE WHEN COALESCE(assistant.incomplete_usable,0)=1 THEN 'partial' ELSE 'missing' END WHEN COALESCE(assistant.recovered_usable,0)=1 THEN 'recovered' WHEN COALESCE(assistant.normal_usable,0)=1 THEN 'present' WHEN turn.terminal_assistant_contract='required' THEN 'missing' WHEN turn.terminal_assistant_contract='optional' THEN 'unverified_empty' WHEN turn.terminal_assistant_contract='not_applicable' THEN 'intentionally_empty' END AS disposition FROM conversation_turns AS turn LEFT JOIN assistant ON assistant.turn_id=turn.id WHERE turn.terminal_state IS NOT NULL AND turn.terminal_assistant_contract IS NOT NULL) SELECT COUNT(*) FROM derived JOIN conversation_turns AS turn ON turn.id=derived.id WHERE turn.output_disposition IS NOT derived.disposition",
    )
}

fn inspect_artifacts(
    store: &ArtifactStore,
    records: Vec<ArtifactRecord>,
    referenced_objects: u64,
    broken_references: u64,
) -> ArtifactIntegrity {
    let mut report = ArtifactIntegrity {
        objects: records.len() as u64,
        referenced_objects,
        bytes: 0,
        missing_files: 0,
        size_mismatches: 0,
        digest_mismatches: 0,
        path_mismatches: 0,
        files_without_rows: 0,
        broken_references,
    };
    let row_paths = records
        .iter()
        .map(|record| record.storage_path.clone())
        .collect::<HashSet<_>>();
    report.files_without_rows = store
        .stored_files()
        .map(|files| {
            files
                .into_iter()
                .filter(|path| !row_paths.contains(path))
                .count() as u64
        })
        .unwrap_or(1);
    for record in records {
        report.bytes = report.bytes.saturating_add(record.byte_count);
        let Ok(path) = store.owned_local_path(&record.conversation_id, &record.storage_path) else {
            if record.storage_path.is_file() {
                report.path_mismatches += 1;
            } else {
                report.missing_files += 1;
            }
            continue;
        };
        if !path.is_file() {
            report.missing_files += 1;
            continue;
        }
        match path.metadata() {
            Ok(metadata) if metadata.len() != record.byte_count => report.size_mismatches += 1,
            Err(_) => {
                report.missing_files += 1;
                continue;
            }
            Ok(_) => {}
        }
        if file_sha256(&path).as_deref() != Ok(record.sha256.as_str()) {
            report.digest_mismatches += 1;
        }
    }
    report
}

fn inspect_staging(
    store: &ArtifactStore,
    active_ingests: u64,
    expired_ingests: u64,
    expected: &HashSet<String>,
    now: i64,
) -> Result<StagingIntegrity, String> {
    let entries = store.staging_entries_for_diagnostics()?;
    let available: HashSet<&str> = entries
        .iter()
        .filter(|entry| entry.recognized)
        .map(|entry| entry.name.as_str())
        .collect();
    let missing_files = expected
        .iter()
        .filter(|name| !available.contains(name.as_str()))
        .count() as u64;
    let mut orphan_files = 0;
    let mut old_orphan_files = 0;
    for entry in entries {
        if entry.recognized && expected.contains(&entry.name) {
            continue;
        }
        orphan_files += 1;
        if entry.modified_at <= now.saturating_sub(20 * 60) {
            old_orphan_files += 1;
        }
    }
    Ok(StagingIntegrity {
        active_ingests,
        expired_ingests,
        missing_files,
        orphan_files,
        old_orphan_files,
    })
}

fn scalar(connection: &Connection, sql: &str) -> Result<u64, String> {
    connection
        .query_row(sql, [], |row| row.get(0))
        .map_err(db_error)
}

fn file_sha256(path: &PathBuf) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; 256 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn database_healthy(report: &DatabaseIntegrity) -> bool {
    report.schema_current
        && report.quick_check_failures == 0
        && report.foreign_key_violations == 0
        && report.sequence_conflicts == 0
        && report.last_sequence_mismatches == 0
        && report.canonical_identity_violations == 0
        && report.revision_violations == 0
        && report.output_disposition_mismatches == 0
        && report.content_block_violations == 0
}

fn artifact_healthy(report: &ArtifactIntegrity) -> bool {
    report.missing_files == 0
        && report.size_mismatches == 0
        && report.digest_mismatches == 0
        && report.path_mismatches == 0
        && report.files_without_rows == 0
        && report.broken_references == 0
}

fn staging_healthy(report: &StagingIntegrity) -> bool {
    report.expired_ingests == 0 && report.missing_files == 0 && report.old_orphan_files == 0
}
