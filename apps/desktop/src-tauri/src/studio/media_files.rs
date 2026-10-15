//! Native-selected reads and atomic immutable image publication.
use std::path::Path;

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};

use super::{
    checked_file::{CheckedFile, DirectoryChain, Identity},
    exchange_file::OwnedFile,
    file_io,
    host::errors,
    manifest,
    media_registry::{self, MAX_FILE_BYTES},
    no_replace, raster,
    state::Project,
};

/// Called only for a path retained from a native chooser or one-use drop token.
pub(crate) fn read_selected(path: &Path) -> Result<Vec<u8>, ServiceError> {
    if !path.is_absolute() || path.to_str().is_none_or(|path| path.len() > 4096) {
        return Err(errors::invalid());
    }
    let parent = path.parent().ok_or_else(errors::invalid)?;
    let name = path.file_name().ok_or_else(errors::invalid)?;
    CheckedFile::open(parent, Path::new(name), MAX_FILE_BYTES, None)?.read(MAX_FILE_BYTES)
}

/// The caller repeats account/client/path authority immediately before this worker.
/// Cancellation checks are repeated before its atomic publication.
pub(crate) fn install(
    project: &Project,
    bytes: &[u8],
    check: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    install_as(project, bytes, "imported", check)
}

/// Same ImageIO limits, immutable SHA-1 publication and directory/file owners as an import;
/// only the recorded provenance differs (contracts 13.4).
pub(crate) fn install_generated(
    project: &Project,
    bytes: &[u8],
    check: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    install_as(project, bytes, "generated", check)
}

fn install_as(
    project: &Project,
    bytes: &[u8],
    source: &str,
    check: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    check()?;
    let image = raster::inspect(bytes)?;
    let hash = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let directory = media_directory(&project.directory, &hash[..2])?;
    let parents = DirectoryChain::capture(&directory)?;
    let name = format!("{hash}.{}", image.ext);
    let destination = directory.join(&name);
    let result = manifest::Media {
        hash,
        ext: image.ext.into(),
        mime: media_registry::mime(image.ext)
            .ok_or_else(errors::invalid)?
            .into(),
        bytes: bytes.len() as u64,
        width: image.width,
        height: image.height,
        source: source.into(),
    };
    match destination.symlink_metadata() {
        Ok(_) => {
            same_bytes(&directory, Path::new(&name), bytes, None)?;
            check()?;
            return Ok(result);
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(errors::invalid()),
    }
    check()?;
    let temporary = format!(".studio-media-{}", uuid::Uuid::new_v4());
    let owned = OwnedFile::create(&directory, Path::new(&temporary), bytes)?;
    let publication = (|| {
        let before = Identity::of(
            &owned
                .path()
                .symlink_metadata()
                .map_err(|_| errors::invalid())?,
        )?;
        check()?;
        parents.verify()?;
        owned.verify()?;
        no_replace::publish(owned.path(), &destination)?;
        parents.verify()?;
        same_bytes(&directory, Path::new(&name), bytes, Some(before))?;
        exec_domain::fs::sync_parent_directory(&directory);
        check()
    })();
    // This temporary file has never been sent to a host; no correlated owner exists.
    // A successful publication is immutable and is never deleted on later refusal.
    let cleanup = owned.remove_after_settlement();
    match publication {
        Ok(()) => cleanup.map(|()| result),
        Err(error) if error.code == "name_taken" => {
            cleanup?;
            parents.verify()?;
            same_bytes(&directory, Path::new(&name), bytes, None)?;
            check()?;
            Ok(result)
        }
        Err(error) => {
            cleanup?;
            Err(error)
        }
    }
}

fn media_directory(project: &Path, prefix: &str) -> Result<std::path::PathBuf, ServiceError> {
    let mut parents = DirectoryChain::capture(project)?;
    let mut current = project.to_owned();
    for segment in ["media", prefix] {
        parents.verify()?;
        current.push(segment);
        match std::fs::create_dir(&current) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(errors::invalid()),
        }
        parents.verify()?;
        file_io::directory(&current, false)?;
        parents = DirectoryChain::capture(&current)?;
    }
    Ok(current)
}

fn same_bytes(
    root: &Path,
    name: &Path,
    bytes: &[u8],
    expected: Option<Identity>,
) -> Result<(), ServiceError> {
    let checked = CheckedFile::open(root, name, MAX_FILE_BYTES, Some(bytes.len()))?;
    if expected.is_some_and(|identity| {
        checked
            .path
            .symlink_metadata()
            .ok()
            .and_then(|metadata| Identity::of(&metadata).ok())
            != Some(identity)
    }) {
        return Err(errors::invalid());
    }
    if checked.read(MAX_FILE_BYTES)? != bytes {
        return Err(errors::invalid());
    }
    Ok(())
}

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod generated_tests;
#[cfg(test)]
mod tests;
