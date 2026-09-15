use std::path::Path;

use super::super::types::FileFingerprint;

/// Resolve (device, inode) for a path.
pub fn fingerprint(path: &Path) -> Option<FileFingerprint> {
    fingerprint_of(&std::fs::metadata(path).ok()?)
}

/// Resolve identity metadata already obtained from an open file descriptor.
pub fn fingerprint_of(metadata: &std::fs::Metadata) -> Option<FileFingerprint> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(FileFingerprint {
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            modified_ms: modified_ms(metadata),
        })
    }
    #[cfg(not(unix))]
    {
        Some(FileFingerprint {
            device: 0,
            inode: 0,
            size: metadata.len(),
            modified_ms: modified_ms(metadata),
        })
    }
}

fn modified_ms(metadata: &std::fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}
