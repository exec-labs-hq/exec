use std::path::PathBuf;
use std::time::Instant;

use rusqlite::{Connection, OpenFlags};

use super::super::artifacts::ArtifactStore;
use super::super::{db_error, Store};
use super::artifacts::inspect_artifacts;
use super::database::database_snapshot;
use super::health::{artifact_healthy, database_healthy, staging_healthy};
use super::staging::inspect_staging;
use super::TranscriptIntegrityReport;

impl Store {
    pub fn transcript_integrity_report(
        &self,
        artifacts: &ArtifactStore,
        now: i64,
    ) -> Result<TranscriptIntegrityReport, String> {
        let started = Instant::now();
        let database_path = {
            let connection = self.lock_connection()?;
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
            let connection = self.lock_connection()?;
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
