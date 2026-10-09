use super::{content_hash, dir::Dir, NoteError, Result};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
const MAX_OPERATIONS: usize = 4096;
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecoveryFiles {
    pub operation_id: String,
    pub intended_path: PathBuf,
    pub preimage_path: Option<PathBuf>,
    pub displaced_path: Option<PathBuf>,
}
pub struct RecoverySpool {
    pub(crate) dir: Dir,
    pub(crate) lock: Mutex<()>,
}
impl RecoverySpool {
    pub fn new(root: &Path) -> Result<Self> {
        Ok(Self {
            dir: Dir::open(root, true, true)?,
            lock: Mutex::new(()),
        })
    }
    pub fn prepare(
        &self,
        operation_id: &str,
        intended: &[u8],
        preimage: Option<&[u8]>,
    ) -> Result<RecoveryFiles> {
        let _guard = self.lock.lock().map_err(|_| NoteError::Limit)?;
        if operation_id.is_empty() || operation_id.len() > 200 {
            return Err(NoteError::Invalid("bad operation id".into()));
        }
        let key = content_hash(operation_id.as_bytes());
        let names = self.dir.names()?;
        if !names.contains(&key) && names.len() >= MAX_OPERATIONS {
            return Err(NoteError::Limit);
        }
        let used = super::spool_limits::used_bytes(&self.dir)?;
        if used + intended.len() as u64 + preimage.map_or(0, |b| b.len() as u64)
            > super::spool_limits::MAX_BYTES
        {
            return Err(NoteError::Limit);
        }
        let operation = self.dir.child(&key, true, true)?;
        save_once(&operation, "intended", intended)?;
        if let Some(bytes) = preimage {
            save_once(&operation, "preimage", bytes)?;
        }
        Ok(RecoveryFiles {
            operation_id: operation_id.into(),
            intended_path: operation.path.join("intended"),
            preimage_path: preimage.map(|_| operation.path.join("preimage")),
            displaced_path: None,
        })
    }
    pub(crate) fn capture(&self, files: &mut RecoveryFiles, bytes: &[u8]) -> Result<()> {
        let _guard = self.lock.lock().map_err(|_| NoteError::Limit)?;
        if super::spool_limits::used_bytes(&self.dir)? + bytes.len() as u64
            > super::spool_limits::MAX_BYTES
        {
            return Err(NoteError::Limit);
        }
        let operation =
            self.dir
                .child(&content_hash(files.operation_id.as_bytes()), false, true)?;
        let name = format!("displaced-{}", uuid::Uuid::new_v4());
        operation.create(&name, bytes, 0o600)?;
        files.displaced_path = Some(operation.path.join(name));
        Ok(())
    }
    /// Call only after the caller's durable operation receipt commits.
    pub fn complete(&self, operation_id: &str) -> Result<()> {
        let key = content_hash(operation_id.as_bytes());
        let operation = match self.dir.child(&key, false, true) {
            Ok(dir) => dir,
            Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        self.reconcile_capture(operation_id)?;
        let _guard = self.lock.lock().map_err(|_| NoteError::Limit)?;
        if operation.regular_exists("conflict")? {
            return Err(super::conflict("unresolved_recovery_conflict"));
        }
        if operation.regular_exists("reviewed")? {
            return Ok(()); // Explicitly reviewed versions remain available after the SQL receipt.
        }
        for name in operation.names()? {
            operation.unlink(&name)?;
        }
        let name = super::dir::component(&key)?;
        use std::os::fd::AsRawFd;
        if unsafe { libc::unlinkat(self.dir.file.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) }
            != 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        self.dir.sync()
    }
}
fn save_once(dir: &Dir, name: &str, bytes: &[u8]) -> Result<()> {
    match dir.read(name, 4 * 1024 * 1024) {
        Ok(existing) if existing == bytes => Ok(()),
        Ok(_) => Err(super::conflict("operation_reused")),
        Err(NoteError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            dir.create(name, bytes, 0o600)
        }
        Err(e) => Err(e),
    }
}
