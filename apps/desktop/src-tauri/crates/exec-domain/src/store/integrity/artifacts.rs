use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;

use sha2::{Digest, Sha256};

use super::super::artifacts::ArtifactStore;
use super::types::ArtifactRecord;
use super::ArtifactIntegrity;

pub fn inspect_artifacts(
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
