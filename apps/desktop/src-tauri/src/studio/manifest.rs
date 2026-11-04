//! Bounded metadata only. The TypeScript project reader owns scene interpretation.
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::{file_io, host::errors};

/// The content folder's index of pages, media and settings, written by the TypeScript project writer.
pub(crate) use exec_domain::manifests::canvas::FILE;
pub(crate) use exec_domain::manifests::canvas::{
    image_reference, project_id, Manifest, Media, MANIFEST_LIMIT,
};

pub(crate) fn read(directory: &Path) -> Result<Manifest, ServiceError> {
    let bytes = file_io::read(directory, Path::new(FILE), MANIFEST_LIMIT)?;
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|_| errors::invalid())?;
    if !exec_domain::manifests::canvas::manifest_is_valid(&manifest) {
        return Err(errors::invalid());
    }
    Ok(manifest)
}
