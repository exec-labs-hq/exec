//! Bounded metadata only. The TypeScript project reader owns scene interpretation.
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::{file_io, host::errors};

/// The content folder's index of pages, media and settings, written by the TypeScript project writer.
pub(crate) use exec_domain::manifests::canvas::FILE;
#[allow(unused_imports)]
pub(crate) use exec_domain::manifests::canvas::{
    audio_reference, image_reference, max_bytes_for_kind, media_reference, project_id, sha1_hex,
    video_reference, Manifest, Media, MediaKind, AUDIO_MAX_BYTES, IMAGE_MAX_BYTES, MANIFEST_LIMIT,
    VIDEO_MAX_BYTES,
};

pub(crate) fn read(directory: &Path) -> Result<Manifest, ServiceError> {
    let bytes = file_io::read(directory, Path::new(FILE), MANIFEST_LIMIT)?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| errors::invalid())?;
    if !exec_domain::manifests::canvas::manifest_is_valid(&manifest) {
        return Err(errors::invalid());
    }
    Ok(manifest)
}
