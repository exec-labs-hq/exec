//! Offline hook spool writer and startup drainer.

use chrono::Utc;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

use super::envelope::IngestEventEnvelope;
use exec_memory_protocol::errors::MemoryProtocolError;

const MAX_SPOOL_FILES: usize = 500;
const LOCK_RETRIES: usize = 50;
const LOCK_RETRY_DELAY: Duration = Duration::from_millis(20);

pub struct SpoolManager {
    spool_dir: PathBuf,
}

impl SpoolManager {
    pub fn new(spool_dir: PathBuf) -> Self {
        Self { spool_dir }
    }

    pub fn ensure_dir(&self) -> Result<(), MemoryProtocolError> {
        fs::create_dir_all(&self.spool_dir).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to create spool dir: {e}"))
        })?;
        let metadata = fs::symlink_metadata(&self.spool_dir).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to inspect spool dir: {e}"))
        })?;
        if !metadata.file_type().is_dir() {
            return Err(MemoryProtocolError::InvalidRequest(
                "Spool directory is not a real directory".into(),
            ));
        }
        fs::set_permissions(&self.spool_dir, fs::Permissions::from_mode(0o700)).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to secure spool dir: {e}"))
        })?;
        Ok(())
    }

    /// Write an event batch to a spool file atomically (.tmp -> .jsonl)
    pub fn write_spool(
        &self,
        events: &[IngestEventEnvelope],
    ) -> Result<PathBuf, MemoryProtocolError> {
        self.ensure_dir()?;
        let _write_lock = self.acquire_write_lock()?;
        self.ensure_capacity()?;
        let now = Utc::now().timestamp_millis();
        let id = Uuid::new_v4();
        let file_name = format!("{now}_{id}.jsonl");
        let tmp_path = self.spool_dir.join(format!("{file_name}.tmp"));
        let final_path = self.spool_dir.join(file_name);

        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| MemoryProtocolError::Internal(format!("Failed to open spool tmp: {e}")))?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to secure spool tmp: {e}"))
            })?;

        for ev in events {
            let line = serde_json::to_string(ev)
                .map_err(|e| MemoryProtocolError::Internal(format!("Serialization error: {e}")))?;
            writeln!(file, "{line}")
                .map_err(|e| MemoryProtocolError::Internal(format!("Spool write error: {e}")))?;
        }
        file.flush()
            .map_err(|e| MemoryProtocolError::Internal(format!("Spool flush error: {e}")))?;
        file.sync_all()
            .map_err(|e| MemoryProtocolError::Internal(format!("Spool sync error: {e}")))?;
        drop(file);

        fs::rename(&tmp_path, &final_path)
            .map_err(|e| MemoryProtocolError::Internal(format!("Spool rename error: {e}")))?;
        // A power loss after rename may otherwise lose the directory entry.
        let _ = File::open(&self.spool_dir).and_then(|dir| dir.sync_all());

        Ok(final_path)
    }

    /// List pending batches in creation order. Each file is read independently so
    /// one damaged batch does not prevent replay of later batches.
    pub fn pending_files(&self) -> Result<Vec<PathBuf>, MemoryProtocolError> {
        if !self.spool_dir.exists() {
            return Ok(Vec::new());
        }

        let mut entries = Vec::new();
        let rd = fs::read_dir(&self.spool_dir)
            .map_err(|e| MemoryProtocolError::Internal(format!("Failed to read spool dir: {e}")))?;

        for entry in rd {
            let entry = entry.map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to list spool file: {e}"))
            })?;
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("jsonl") {
                entries.push(path);
            }
        }
        entries.sort();
        Ok(entries)
    }

    /// A malformed or unreadable line invalidates the batch. Its file remains
    /// pending for repair instead of silently losing the affected events.
    pub fn read_spool_file(path: &Path) -> Result<Vec<IngestEventEnvelope>, MemoryProtocolError> {
        let metadata = fs::symlink_metadata(path).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to inspect spool file: {e}"))
        })?;
        if !metadata.file_type().is_file() {
            return Err(MemoryProtocolError::InvalidRequest(
                "Spool batch is not a real file".into(),
            ));
        }
        let file = File::open(path).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to open spool file: {e}"))
        })?;
        let mut batch = Vec::new();
        for line in BufReader::new(file).lines() {
            let line = line.map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to read spool line: {e}"))
            })?;
            let event = serde_json::from_str(&line).map_err(|e| {
                MemoryProtocolError::InvalidRequest(format!("Malformed spool line: {e}"))
            })?;
            batch.push(event);
        }
        Ok(batch)
    }

    pub fn delete_spool_file(path: &Path) -> Result<(), MemoryProtocolError> {
        if path.exists() {
            fs::remove_file(path).map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to delete spool file: {e}"))
            })?;
        }
        Ok(())
    }

    fn ensure_capacity(&self) -> Result<(), MemoryProtocolError> {
        let mut count = 0;
        for entry in fs::read_dir(&self.spool_dir)
            .map_err(|e| MemoryProtocolError::Internal(format!("Failed to inspect spool: {e}")))?
        {
            let entry = entry.map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to inspect spool entry: {e}"))
            })?;
            if entry.path().extension().and_then(|value| value.to_str()) == Some("jsonl") {
                count += 1;
                if count >= MAX_SPOOL_FILES {
                    return Err(MemoryProtocolError::StorageQuotaExceeded(
                        "Offline memory spool is full".into(),
                    ));
                }
            }
        }
        Ok(())
    }

    fn acquire_write_lock(&self) -> Result<File, MemoryProtocolError> {
        let path = self.spool_dir.join(".write.lock");
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(&path)
            .map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to open spool lock: {e}"))
            })?;
        let metadata = fs::symlink_metadata(&path).map_err(|e| {
            MemoryProtocolError::Internal(format!("Failed to inspect spool lock: {e}"))
        })?;
        if !metadata.file_type().is_file() {
            return Err(MemoryProtocolError::InvalidRequest(
                "Spool lock is not a real file".into(),
            ));
        }
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| {
                MemoryProtocolError::Internal(format!("Failed to secure spool lock: {e}"))
            })?;
        for _ in 0..LOCK_RETRIES {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(fs::TryLockError::WouldBlock) => {
                    std::thread::sleep(LOCK_RETRY_DELAY);
                }
                Err(fs::TryLockError::Error(error)) => {
                    return Err(MemoryProtocolError::Internal(format!(
                        "Failed to lock spool: {error}"
                    )))
                }
            }
        }
        Err(MemoryProtocolError::ServiceUnavailable(
            "Offline memory spool is busy".into(),
        ))
    }
}
