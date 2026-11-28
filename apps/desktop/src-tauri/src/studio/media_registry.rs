//! Verified immutable file descriptors, bounded independently of the media index.
mod descriptor;
pub(crate) mod export_handle;
mod kinds;
use descriptor::read_exact_at;
use export_handle::ExportHandleTable;
#[allow(unused_imports)]
pub(crate) use kinds::{
    has_supported_audio_extension, has_supported_image_extension, has_supported_video_extension,
    is_icloud_image_placeholder, is_icloud_placeholder, is_unsupported_video_extension, mime,
    ALL_IMPORT_EXTENSIONS, AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, MAX_AUDIO_BYTES, MAX_AUDIO_MIB,
    MAX_DISPLAY_NAME_CHARS, MAX_FILE_BYTES, MAX_FILE_MIB, MAX_IMAGE_MP, MAX_IMAGE_PIXELS,
    MAX_IMAGE_SIDE, MAX_IMPORT_FILES, MAX_PATH_BYTES, MAX_PICKER_PATHS, MAX_VIDEO_BYTES,
    MAX_VIDEO_MIB, UNSUPPORTED_VIDEO_EXTENSIONS, VIDEO_EXTENSIONS,
};

use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};

use super::{checked_file::DirectoryChain, file_io, host::errors, manifest, state::Project};

pub(crate) struct MediaRegistry {
    cached: Mutex<HashMap<Key, (Arc<CachedMedia>, Instant)>>,
    export_handles: ExportHandleTable,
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
        let kind = manifest::media_reference(hash, ext).ok_or_else(errors::invalid)?;
        let media = project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(hash)
            .cloned()
            .ok_or_else(errors::invalid)?;
        let max_bytes = manifest::max_bytes_for_kind(kind);
        let side_too_large = media.width > MAX_IMAGE_SIDE || media.height > MAX_IMAGE_SIDE;
        let zero_dim = media.width == 0 || media.height == 0;
        let dims_invalid = side_too_large
            || match kind {
                manifest::MediaKind::Image => {
                    zero_dim || media.width.saturating_mul(media.height) > MAX_IMAGE_PIXELS
                }
                manifest::MediaKind::Video => zero_dim,
                manifest::MediaKind::Audio => false,
            };
        if media.ext != ext
            || media.resolved_kind() != kind
            || media.bytes == 0
            || media.bytes > max_bytes
            || dims_invalid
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
            export_handles: ExportHandleTable::new(),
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
        self.export_handles.clear();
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

    /// Validates a managed WOFF2 font blob on disk (SHA-1 path, <=4 MiB, `wOF2` header).
    pub(crate) fn resolve_font_path(
        &self,
        project: &Arc<Project>,
        hash: &str,
    ) -> Result<PathBuf, ServiceError> {
        if !manifest::sha1_hex(hash) {
            return Err(errors::invalid());
        }
        let relative = format!("media/{}/{hash}.woff2", &hash[..2]);
        super::media_scheme::motion::read_verified_font(
            &project.directory,
            Path::new(&relative),
            hash,
        )?;
        Ok(project.directory.join(relative))
    }

    /// Validates an admitted project media blob on disk without reading the whole file into RAM.
    pub(crate) fn resolve_media_path(
        &self,
        project: &Arc<Project>,
        hash: &str,
        ext: &str,
    ) -> Result<PathBuf, ServiceError> {
        if ext.eq_ignore_ascii_case("woff2") {
            return self.resolve_font_path(project, hash);
        }
        if let Some(path) =
            super::commands::resolve_motion3d_asset_path(&project.directory, hash, ext)?
        {
            return Ok(path);
        }
        let kind = manifest::media_reference(hash, ext).ok_or_else(errors::invalid)?;
        let key = Key::admit(project, hash, ext)?;
        let limit = usize::try_from(manifest::max_bytes_for_kind(kind)).unwrap_or(usize::MAX);
        let relative = format!("media/{}/{hash}.{ext}", &hash[..2]);
        let (_file, path, metadata) =
            file_io::open_read(&project.directory, Path::new(&relative), limit)?;
        if metadata.len() != key.bytes {
            return Err(errors::invalid());
        }
        Ok(path)
    }

    fn resolve_with<F: FnOnce()>(
        &self,
        project: &Arc<Project>,
        hash: &str,
        ext: &str,
        after_hash: F,
    ) -> Result<Arc<CachedMedia>, ServiceError> {
        let kind = manifest::media_reference(hash, ext).ok_or_else(errors::invalid)?;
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
        let full_path = project.directory.join(&relative);
        let parents = DirectoryChain::capture(full_path.parent().ok_or_else(errors::invalid)?)?;
        let limit = usize::try_from(manifest::max_bytes_for_kind(kind)).unwrap_or(usize::MAX);
        let (file, path, metadata) =
            file_io::open_read(&project.directory, Path::new(&relative), limit)?;
        if metadata.len() != key.bytes {
            return Err(errors::invalid());
        }
        let stamp = Stamp::of(&metadata)?;
        if kind == manifest::MediaKind::Image {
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

#[cfg(test)]
mod tests;
