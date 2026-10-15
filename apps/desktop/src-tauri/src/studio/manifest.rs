//! Bounded metadata only. The TypeScript project reader owns scene interpretation.
use std::collections::HashSet;
use std::path::Path;

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::{file_io, host::errors};

/// The content folder's index of pages, media and settings, written by the TypeScript project writer.
pub(crate) const FILE: &str = "canvas.json";
pub(crate) const MANIFEST_LIMIT: usize = 8 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    pub(crate) schema: u64,
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) created_at: String,
    pub(crate) engine: String,
    pub(crate) root: String,
    pub(crate) pages: Vec<Page>,
    pub(crate) media: Vec<Media>,
}
#[derive(Deserialize)]
pub(crate) struct Page {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) file: String,
}
#[derive(Clone, Deserialize)]
pub(crate) struct Media {
    pub(crate) hash: String,
    pub(crate) ext: String,
    pub(crate) mime: String,
    pub(crate) bytes: u64,
    pub(crate) width: u64,
    pub(crate) height: u64,
    pub(crate) source: String,
}

pub(crate) fn read(directory: &Path) -> Result<Manifest, ServiceError> {
    let bytes = file_io::read(directory, Path::new(FILE), MANIFEST_LIMIT)?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| errors::invalid())?;
    if manifest.schema != 1
        || manifest.engine != "exec-studio@1"
        || !project_id(&manifest.id)
        || manifest.title.trim().is_empty()
        || manifest.title.chars().count() > 256
        || manifest.pages.is_empty()
        || manifest.pages.len() > 1_000
        || chrono::DateTime::parse_from_rfc3339(&manifest.created_at).is_err()
    {
        return Err(errors::invalid());
    }
    let mut ids = HashSet::from([manifest.root.as_str()]);
    let mut files = HashSet::new();
    if manifest.root.is_empty() || manifest.root.len() > 128 {
        return Err(errors::invalid());
    }
    for page in &manifest.pages {
        if page.id.is_empty()
            || page.id.len() > 128
            || page.name.is_empty()
            || page.name.chars().count() > 256
            || !page.file.starts_with("pages/")
            || !super::watcher::persisted_file(&page.file)
            || !ids.insert(page.id.as_str())
            || !files.insert(page.file.as_str())
        {
            return Err(errors::invalid());
        }
    }
    let mut hashes = HashSet::new();
    for media in &manifest.media {
        if !image_reference(&media.hash, &media.ext)
            || !hashes.insert(media.hash.as_str())
            || !matches!(media.source.as_str(), "imported" | "generated")
            || media.mime.is_empty()
            || media.bytes > 128 * 1024 * 1024
            || !(1..=16384).contains(&media.width)
            || !(1..=16384).contains(&media.height)
        {
            return Err(errors::invalid());
        }
    }
    Ok(manifest)
}

pub(crate) fn project_id(value: &str) -> bool {
    value.len() <= 128
        && value.strip_prefix("cp_").is_some_and(|tail| {
            !tail.is_empty()
                && tail.bytes().all(|byte| {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-'
                })
        })
}

pub(crate) fn image_reference(hash: &str, ext: &str) -> bool {
    hash.len() == 40
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "gif")
}
