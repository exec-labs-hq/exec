use super::{content_hash, dir::Dir, NoteError, RecoveryFiles, RecoverySpool, Result};
use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize)]
struct Capture {
    lane: std::path::PathBuf,
    identity: (u64, u64),
    filename: String,
    source: String,
}
impl RecoverySpool {
    pub(crate) fn record_capture(
        &self,
        files: &RecoveryFiles,
        dir: &Dir,
        filename: &str,
        source: &str,
    ) -> Result<()> {
        let operation =
            self.dir
                .child(&content_hash(files.operation_id.as_bytes()), false, true)?;
        let capture = Capture {
            lane: dir.path.clone(),
            identity: dir.identity()?,
            filename: filename.into(),
            source: source.into(),
        };
        let bytes = serde_json::to_vec(&capture)
            .map_err(|_| NoteError::Invalid("invalid capture manifest".into()))?;
        // Each publication uses an operation stage id, so intent names cannot be replaced.
        operation.create("capture.json", &bytes, 0o600)
    }
    pub(crate) fn mark_conflict(&self, files: &RecoveryFiles) -> Result<()> {
        let operation =
            self.dir
                .child(&content_hash(files.operation_id.as_bytes()), false, true)?;
        if !operation.regular_exists("conflict")? {
            operation.create("conflict", b"conflict", 0o600)?;
        }
        Ok(())
    }
    /// Reads only owned spool payloads by operation identity, never arbitrary SQL paths.
    pub fn read_intended(&self, operation_id: &str) -> Result<Vec<u8>> {
        let operation = self
            .dir
            .child(&content_hash(operation_id.as_bytes()), false, true)?;
        operation.read("intended", 4 * 1024 * 1024)
    }
    pub fn read_preimage(&self, operation_id: &str) -> Result<Option<Vec<u8>>> {
        let operation = self
            .dir
            .child(&content_hash(operation_id.as_bytes()), false, true)?;
        match operation.read("preimage", 4 * 1024 * 1024) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }
    /// Before SQL replay, capture any file left by a crash immediately after exchange.
    pub fn reconcile_capture(&self, operation_id: &str) -> Result<()> {
        let operation = self
            .dir
            .child(&content_hash(operation_id.as_bytes()), false, true)?;
        if operation.regular_exists("conflict")? {
            return Err(super::conflict("recovery_conflict"));
        }
        let manifest = match operation.read("capture.json", 4096) {
            Ok(bytes) => bytes,
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        let capture: Capture = serde_json::from_slice(&manifest)
            .map_err(|_| NoteError::Invalid("invalid capture manifest".into()))?;
        if !capture.filename.starts_with(".exec-memory-") || !capture.filename.ends_with(".tmp") {
            return Err(NoteError::Invalid("invalid capture name".into()));
        }
        let lane = Dir::open(&capture.lane, false, false)?;
        if lane.identity()? != capture.identity {
            return Err(super::conflict("changed_recovery_root"));
        }
        let bytes = match lane.read(&capture.filename, 4 * 1024 * 1024) {
            Ok(bytes) => bytes,
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                operation.unlink("capture.json")?;
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        let intended = self.read_intended(operation_id)?;
        let preimage = self.read_preimage(operation_id)?;
        if bytes == intended && lane.read(&capture.source, 4 * 1024 * 1024).ok() == preimage {
            lane.unlink(&capture.filename)?;
            operation.unlink("capture.json")?;
            return Ok(());
        }
        let mut files = RecoveryFiles {
            operation_id: operation_id.into(),
            intended_path: operation.path.join("intended"),
            preimage_path: Some(operation.path.join("preimage")),
            displaced_path: None,
        };
        self.capture(&mut files, &bytes)?;
        if self.read_preimage(operation_id)?.as_deref() != Some(bytes.as_slice()) {
            self.mark_conflict(&files)?;
            return Err(NoteError::Conflict {
                reason: "recovery_late_editor_conflict",
                recovery_paths: vec![
                    files.intended_path,
                    files.displaced_path.unwrap(),
                    lane.path.join(capture.filename),
                ],
            });
        }
        lane.unlink(&capture.filename)
    }
}
