//! Configuration and filesystem security policies for exec-memoryd.

use exec_memory_protocol::errors::MemoryProtocolError;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct MemoryConfig {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub notes_root: PathBuf,
    pub recovery_dir: PathBuf,
    pub parent_lifetime_stdin: bool,
    pub owner_token: Option<String>,
    pub query_socket_path: PathBuf,
    pub ingest_socket_path: PathBuf,
    pub spool_dir: PathBuf,
    pub backup_dir: PathBuf,
    pub home_dir: Option<PathBuf>,
}

pub type MemoryDaemonConfig = MemoryConfig;

impl MemoryConfig {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        let dir = data_dir.into();
        let home_dir = std::env::var("HOME").ok().map(PathBuf::from);
        let socket_dir = Self::resolve_socket_dir(&dir);
        Self {
            db_path: dir.parent().unwrap_or(&dir).join("exec.db"),
            notes_root: home_dir
                .as_ref()
                .map(|home| home.join("exec/memory"))
                .unwrap_or_else(|| dir.join("notes")),
            recovery_dir: dir.join("spool/note-recovery"),
            parent_lifetime_stdin: false,
            owner_token: None,
            query_socket_path: socket_dir.join("memory.sock"),
            ingest_socket_path: socket_dir.join("memory-ingest.sock"),
            spool_dir: dir.join("spool"),
            backup_dir: dir.join("backups"),
            home_dir,
            data_dir: dir,
        }
    }

    pub fn resolve_socket_dir(data_dir: &Path) -> PathBuf {
        let candidate = data_dir.join("memory-ingest.sock");
        if candidate.to_string_lossy().len() < 85 {
            return data_dir.to_path_buf();
        }
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in data_dir.to_string_lossy().as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100_0000_01b3);
        }
        let dir = PathBuf::from("/tmp").join(format!("em-{:012x}", hash & 0xffff_ffff_ffff));
        dir
    }

    pub fn home_dir_string(&self) -> Option<String> {
        self.home_dir
            .as_ref()
            .map(|p| p.to_string_lossy().to_string())
    }

    /// Initializes data directories with strict permissions (0700).
    pub fn ensure_directories(&self) -> Result<(), MemoryProtocolError> {
        self.initialize_directories()
            .map_err(|e| MemoryProtocolError::Internal(format!("Dir creation error: {e}")))
    }

    /// Initializes data directories with strict permissions (0700).
    pub fn initialize_directories(&self) -> std::io::Result<()> {
        for path in [
            &self.data_dir,
            &self.spool_dir,
            &self.recovery_dir,
            &self.notes_root,
            &Self::resolve_socket_dir(&self.data_dir),
        ] {
            crate::notes::dir::Dir::open(path, true, true).map_err(std::io::Error::other)?;
        }

        Ok(())
    }

    /// Sets file permissions to mode 0600.
    pub fn secure_file(&self, path: &Path) -> std::io::Result<()> {
        if path.exists() {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }

    /// Validates that a path is not a symlink.
    pub fn validate_file_security(&self, path: &Path) -> Result<(), String> {
        if !path.exists() {
            return Ok(());
        }
        let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err(format!("Symlinks are forbidden: {}", path.display()));
        }
        Ok(())
    }
}
