//! Explicit retry follows the SQL coordinator's independent lane and digest checks.
use super::{content_hash, dir::Dir, NoteError, RecoveryFiles, RecoverySpool, Result};
use serde::Deserialize;

#[derive(Deserialize)]
struct Capture {
    lane: std::path::PathBuf,
    identity: (u64, u64),
    filename: String,
}
impl RecoverySpool {
    /// Preserve the person's chosen bytes alongside every earlier protected version.
    pub fn preserve_resolution(&self, operation_id: &str, current: Option<&[u8]>) -> Result<()> {
        let operation = self
            .dir
            .child(&content_hash(operation_id.as_bytes()), false, true)?;
        if let Some(bytes) = current {
            let mut files = RecoveryFiles {
                operation_id: operation_id.into(),
                intended_path: operation.path.join("intended"),
                preimage_path: None,
                displaced_path: None,
            };
            self.capture(&mut files, bytes)?;
        }
        Ok(())
    }
    /// Caller must prove every operation target still matches its checked preconditions.
    /// Startup never calls this: only an explicit retry may clear a reviewed conflict.
    pub fn review_conflict(&self, operation_id: &str) -> Result<()> {
        self.dir.revalidate()?;
        let operation = self
            .dir
            .child(&content_hash(operation_id.as_bytes()), false, true)?;
        match operation.read("capture.json", 4096) {
            Ok(manifest) => {
                let capture: Capture = serde_json::from_slice(&manifest)
                    .map_err(|_| NoteError::Invalid("invalid capture manifest".into()))?;
                if !capture.filename.starts_with(".exec-memory-")
                    || !capture.filename.ends_with(".tmp")
                {
                    return Err(NoteError::Invalid("invalid capture name".into()));
                }
                let lane = Dir::open(&capture.lane, false, false)?;
                if lane.identity()? != capture.identity {
                    return Err(super::conflict("changed_recovery_root"));
                }
                match lane.read(&capture.filename, 4 * 1024 * 1024) {
                    Ok(bytes) => {
                        lane.protect(&capture.filename)?;
                        let mut files = RecoveryFiles {
                            operation_id: operation_id.into(),
                            intended_path: operation.path.join("intended"),
                            preimage_path: None,
                            displaced_path: None,
                        };
                        self.capture(&mut files, &bytes)?;
                        // Never remove the captured name until its bytes are durably private.
                        lane.unlink(&capture.filename)?;
                    }
                    Err(NoteError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            Err(NoteError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        if !operation.regular_exists("reviewed")? {
            operation.create("reviewed", b"explicit retry reviewed", 0o600)?;
        }
        for name in ["capture.json", "conflict"] {
            match operation.unlink(name) {
                Ok(()) => {}
                Err(NoteError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reviewed_retry_retains_displaced_bytes_after_receipt_cleanup() {
        let root = tempfile::tempdir().unwrap();
        let spool = RecoverySpool::new(&root.path().join("recovery")).unwrap();
        let lane = Dir::open(&root.path().join("lane"), true, false).unwrap();
        lane.create(".exec-memory-capture.tmp", b"late human bytes", 0o644)
            .unwrap();
        let files = spool
            .prepare("retry", b"intended", Some(b"preimage"))
            .unwrap();
        spool
            .record_capture(&files, &lane, ".exec-memory-capture.tmp", "note.md")
            .unwrap();
        spool.mark_conflict(&files).unwrap();
        assert!(spool.complete("retry").is_err());
        spool.review_conflict("retry").unwrap();
        spool.complete("retry").unwrap();
        spool.complete("retry").unwrap();
        let operation = spool
            .dir
            .child(&content_hash(b"retry"), false, true)
            .unwrap();
        let displaced = operation
            .names()
            .unwrap()
            .into_iter()
            .find(|name| name.starts_with("displaced-"))
            .unwrap();
        assert_eq!(
            operation.read(&displaced, 4096).unwrap(),
            b"late human bytes"
        );
        assert!(operation.regular_exists("reviewed").unwrap());
        assert_eq!(spool.read_intended("retry").unwrap(), b"intended");
    }
}
