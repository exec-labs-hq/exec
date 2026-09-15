use super::{ArtifactIntegrity, DatabaseIntegrity, StagingIntegrity};

pub fn database_healthy(report: &DatabaseIntegrity) -> bool {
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

pub fn artifact_healthy(report: &ArtifactIntegrity) -> bool {
    report.missing_files == 0
        && report.size_mismatches == 0
        && report.digest_mismatches == 0
        && report.path_mismatches == 0
        && report.files_without_rows == 0
        && report.broken_references == 0
}

pub fn staging_healthy(report: &StagingIntegrity) -> bool {
    report.expired_ingests == 0 && report.missing_files == 0 && report.old_orphan_files == 0
}
