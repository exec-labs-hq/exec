//! Verified immutable file descriptors, bounded independently of the media index.
mod descriptor;
use descriptor::read_exact_at;

use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};

use super::{checked_file::DirectoryChain, file_io, host::errors, manifest, state::Project};

pub(crate) const MAX_FILE_MIB: u64 = 100;
pub(crate) const MAX_FILE_BYTES: usize = (MAX_FILE_MIB as usize) * 1024 * 1024;
pub(crate) const MAX_IMAGE_MP: u64 = 64;
pub(crate) const MAX_IMAGE_PIXELS: u64 = MAX_IMAGE_MP * 1_000_000;
pub(crate) const MAX_IMAGE_SIDE: u64 = 16_384;
pub(crate) const MAX_IMPORT_FILES: usize = 64;
pub(crate) const MAX_PICKER_PATHS: usize = 1_024;
pub(crate) const MAX_PATH_BYTES: usize = 4_096;
pub(crate) const MAX_DISPLAY_NAME_CHARS: usize = 80;
pub(crate) const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "hif", "avif", "tiff", "tif", "bmp",
];
pub(crate) struct MediaRegistry {
    cached: Mutex<HashMap<Key, (Arc<CachedMedia>, Instant)>>,
    revision: Arc<AtomicU64>,
    pub(crate) workers: Arc<tokio::sync::Semaphore>,
}
pub(crate) struct CachedMedia {
    file: File,
    path: PathBuf,
    metadata: Metadata,
    stamp: Stamp,
    pub(crate) mime: &'static str,
    parents: DirectoryChain,
    key: Key,
    owner: Weak<Project>,
    revision: Arc<AtomicU64>,
    admitted_revision: u64,
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct Key {
    project_id: String,
    directory: PathBuf,
    actor: String,
    thread_id: String,
    local_epoch: u64,
    account_epoch: u64,
    generation: u64,
    hash: String,
    ext: String,
    bytes: u64,
}

impl Key {
    fn admit(project: &Project, hash: &str, ext: &str) -> Result<Self, ServiceError> {
        let media = project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(hash)
            .cloned()
            .ok_or_else(errors::invalid)?;
        if media.ext != ext
            || media.bytes == 0
            || media.bytes > MAX_FILE_BYTES as u64
            || media.width == 0
            || media.height == 0
            || media.width.saturating_mul(media.height) > MAX_IMAGE_PIXELS
        {
            return Err(errors::invalid());
        }
        Ok(Self {
            project_id: project.id.clone(),
            directory: project.directory.clone(),
            actor: project.grant.actor.clone(),
            thread_id: project.grant.thread_id.clone(),
            local_epoch: project.grant.local_epoch,
            account_epoch: project.grant.account_epoch,
            generation: project.generation.load(Ordering::Acquire),
            hash: hash.to_owned(),
            ext: ext.to_owned(),
            bytes: media.bytes,
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    device: u64,
    inode: u64,
    length: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl MediaRegistry {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            cached: Mutex::new(HashMap::new()),
            revision: Arc::new(AtomicU64::new(0)),
            workers: Arc::new(tokio::sync::Semaphore::new(8)),
        })
    }

    pub(crate) fn clear(&self) {
        // Fence outstanding descriptors before waiting for the cache mutex.
        let _ = self
            .revision
            .try_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                value.checked_add(1)
            });
        if let Ok(mut cached) = self.cached.lock() {
            cached.clear();
        } else {
            self.revision.store(u64::MAX, Ordering::Release);
        }
    }

    pub(crate) fn resolve(
        &self,
        project: &Arc<Project>,
        hash: &str,
        ext: &str,
    ) -> Result<Arc<CachedMedia>, ServiceError> {
        self.resolve_with(project, hash, ext, || {})
    }

    fn resolve_with<F: FnOnce()>(
        &self,
        project: &Arc<Project>,
        hash: &str,
        ext: &str,
        after_hash: F,
    ) -> Result<Arc<CachedMedia>, ServiceError> {
        if !manifest::image_reference(hash, ext) {
            return Err(errors::invalid());
        }
        let key = Key::admit(project, hash, ext)?;
        let revision = self.revision.load(Ordering::Acquire);
        if revision == u64::MAX {
            return Err(errors::unavailable());
        }
        let cached = {
            let mut entries = self.cached.lock().map_err(|_| errors::unavailable())?;
            entries.get_mut(&key).map(|(cached, at)| {
                *at = Instant::now();
                cached.clone()
            })
        };
        if let Some(cached) = cached {
            if cached
                .owner
                .upgrade()
                .is_some_and(|owner| Arc::ptr_eq(&owner, project))
                && cached.check().is_ok()
            {
                return Ok(cached);
            }
            let mut entries = self.cached.lock().map_err(|_| errors::unavailable())?;
            if entries
                .get(&key)
                .is_some_and(|(current, _)| Arc::ptr_eq(current, &cached))
            {
                entries.remove(&key);
            }
        }
        let relative = format!("media/{}/{hash}.{ext}", &hash[..2]);
        let parents = DirectoryChain::capture(
            project
                .directory
                .join(&relative)
                .parent()
                .ok_or_else(errors::invalid)?,
        )?;
        let (file, path, metadata) =
            file_io::open_read(&project.directory, Path::new(&relative), MAX_FILE_BYTES)?;
        if metadata.len() != key.bytes {
            return Err(errors::invalid());
        }
        let stamp = Stamp::of(&metadata)?;
        let mut context = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
        let mut block = [0_u8; 64 * 1024];
        let mut offset = 0;
        while offset < metadata.len() {
            let count = (metadata.len() - offset).min(block.len() as u64) as usize;
            read_exact_at(&file, &mut block[..count], offset).map_err(|_| errors::invalid())?;
            context.update(&block[..count]);
            offset += count as u64;
        }
        let digest = context.finish();
        let actual = digest
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        if actual != hash {
            return Err(errors::invalid());
        }
        let cached = Arc::new(CachedMedia {
            file,
            path,
            metadata,
            stamp,
            mime: mime(ext).ok_or_else(errors::invalid)?,
            parents,
            key: key.clone(),
            owner: Arc::downgrade(project),
            revision: self.revision.clone(),
            admitted_revision: revision,
        });
        cached.check()?;
        after_hash();
        let mut entries = self.cached.lock().map_err(|_| errors::unavailable())?;
        if self.revision.load(Ordering::Acquire) != revision {
            return Err(errors::unavailable());
        }
        if entries.len() >= 64 {
            if let Some(oldest) = entries
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(key, _)| key.clone())
            {
                entries.remove(&oldest);
            }
        }
        entries.insert(key, (cached.clone(), Instant::now()));
        Ok(cached)
    }
}

pub(crate) fn mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

pub(crate) fn has_supported_image_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            IMAGE_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

pub(crate) fn is_icloud_placeholder(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("icloud"))
}

pub(crate) fn is_icloud_image_placeholder(path: &Path) -> bool {
    is_icloud_placeholder(path)
        && path
            .file_stem()
            .map(Path::new)
            .is_some_and(has_supported_image_extension)
}

#[cfg(test)]
mod tests;
