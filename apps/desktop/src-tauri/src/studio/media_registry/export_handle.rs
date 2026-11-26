//! Bounded capability handles in `MediaRegistry` for watching exported MP4s without exposing paths.
use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use ring::rand::{SecureRandom, SystemRandom};

use super::descriptor::read_exact_at;
use super::{Stamp, MAX_VIDEO_BYTES};
use crate::studio::{
    checked_file::DirectoryChain, file_io, host::errors, manifest, media_lease::is_hex_token,
};

pub(crate) const MAX_EXPORT_HANDLES: usize = 8;
pub(crate) const MAX_EXPORT_RANGE_BYTES: usize = 2 * 1024 * 1024;
const HANDLE_BYTES: usize = 32;

pub(crate) struct ExportViewerEntry {
    pub(crate) project_id: String,
    pub(crate) local_epoch: u64,
    pub(crate) account_epoch: u64,
    file: File,
    path: PathBuf,
    metadata: Metadata,
    stamp: Stamp,
    parents: DirectoryChain,
    revision: Arc<AtomicU64>,
    admitted_revision: u64,
}

impl ExportViewerEntry {
    pub(crate) fn size(&self) -> u64 {
        self.stamp.length
    }

    fn check(&self, current_epoch: u64) -> Result<Stamp, ServiceError> {
        if self.local_epoch != current_epoch
            || self.revision.load(Ordering::Acquire) != self.admitted_revision
        {
            return Err(errors::unavailable());
        }
        self.parents.verify()?;
        file_io::verify_handle(&self.file, &self.path, &self.metadata)?;
        let descriptor = Stamp::of(&self.file.metadata().map_err(|_| errors::invalid())?)?;
        let path = Stamp::of(
            &self
                .path
                .symlink_metadata()
                .map_err(|_| errors::invalid())?,
        )?;
        // Downloads can receive metadata-only updates after the export is published.
        if descriptor != path
            || descriptor.device != self.stamp.device
            || descriptor.inode != self.stamp.inode
            || descriptor.length != self.stamp.length
            || descriptor.modified != self.stamp.modified
        {
            return Err(errors::invalid());
        }
        if self.revision.load(Ordering::Acquire) != self.admitted_revision {
            return Err(errors::unavailable());
        }
        Ok(descriptor)
    }

    pub(crate) fn read(
        &self,
        current_epoch: u64,
        offset: u64,
        length: usize,
    ) -> Result<Vec<u8>, ServiceError> {
        let before = self.check(current_epoch)?;
        if length > MAX_EXPORT_RANGE_BYTES || offset > self.size() {
            return Err(errors::too_large());
        }
        let available = (self.size() - offset).min(length as u64) as usize;
        let mut bytes = vec![0_u8; available];
        read_exact_at(&self.file, &mut bytes, offset).map_err(|_| errors::invalid())?;
        if self.check(current_epoch)? != before {
            return Err(errors::invalid());
        }
        Ok(bytes)
    }
}

pub(super) struct ExportHandleTable {
    entries: Mutex<HashMap<String, (Arc<ExportViewerEntry>, Instant)>>,
    rng: SystemRandom,
}

impl ExportHandleTable {
    pub(super) fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::with_capacity(MAX_EXPORT_HANDLES)),
            rng: SystemRandom::new(),
        }
    }

    pub(super) fn clear(&self) {
        if let Ok(mut map) = self.entries.lock() {
            map.clear();
        }
    }

    pub(super) fn register(
        &self,
        revision: &Arc<AtomicU64>,
        project_id: &str,
        local_epoch: u64,
        account_epoch: u64,
        path: &Path,
    ) -> Result<String, ServiceError> {
        if !manifest::project_id(project_id) || !path.is_absolute() {
            return Err(errors::invalid());
        }
        let admitted_revision = revision.load(Ordering::Acquire);
        if admitted_revision == u64::MAX {
            return Err(errors::unavailable());
        }
        let parent = path.parent().ok_or_else(errors::invalid)?;
        let file_name = path.file_name().ok_or_else(errors::invalid)?;
        let parents = DirectoryChain::capture(parent)?;
        let limit = usize::try_from(MAX_VIDEO_BYTES).unwrap_or(usize::MAX);
        let (file, opened_path, metadata) =
            file_io::open_read(parent, Path::new(file_name), limit)?;
        if metadata.len() == 0 {
            return Err(errors::invalid());
        }
        let stamp = Stamp::of(&metadata)?;

        let mut raw = [0_u8; HANDLE_BYTES];
        self.rng.fill(&mut raw).map_err(|_| errors::unavailable())?;
        let handle: String = raw.iter().map(|b| format!("{b:02x}")).collect();

        let entry = Arc::new(ExportViewerEntry {
            project_id: project_id.to_owned(),
            local_epoch,
            account_epoch,
            file,
            path: opened_path,
            metadata,
            stamp,
            parents,
            revision: revision.clone(),
            admitted_revision,
        });
        entry.check(local_epoch)?;

        let mut map = self.entries.lock().map_err(|_| errors::unavailable())?;
        if revision.load(Ordering::Acquire) != admitted_revision {
            return Err(errors::unavailable());
        }
        while map.len() >= MAX_EXPORT_HANDLES {
            let Some(oldest) = map
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            map.remove(&oldest);
        }
        map.insert(handle.clone(), (entry, Instant::now()));
        Ok(handle)
    }

    pub(super) fn resolve(
        &self,
        project_id: &str,
        handle: &str,
        current_epoch: u64,
    ) -> Result<Arc<ExportViewerEntry>, ServiceError> {
        if !manifest::project_id(project_id) || !is_hex_token(handle) {
            return Err(errors::invalid());
        }
        let entry = {
            let mut map = self.entries.lock().map_err(|_| errors::unavailable())?;
            map.get_mut(handle).map(|(entry, at)| {
                *at = Instant::now();
                entry.clone()
            })
        }
        .ok_or_else(errors::invalid)?;
        if entry.project_id != project_id {
            return Err(errors::invalid());
        }
        entry.check(current_epoch)?;
        Ok(entry)
    }
}

impl super::MediaRegistry {
    pub(crate) fn register_export_handle(
        &self,
        project_id: &str,
        local_epoch: u64,
        account_epoch: u64,
        path: &Path,
    ) -> Result<String, ServiceError> {
        self.export_handles
            .register(&self.revision, project_id, local_epoch, account_epoch, path)
    }

    pub(crate) fn resolve_export_handle(
        &self,
        project_id: &str,
        handle: &str,
        current_epoch: u64,
    ) -> Result<Arc<ExportViewerEntry>, ServiceError> {
        self.export_handles
            .resolve(project_id, handle, current_epoch)
    }
}
