//! Only a native-selected destination may receive checked export bytes.
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::{
    checked_file::{CheckedFile, DirectoryChain, Identity},
    exchange_file::OwnedFile,
    host::errors,
    no_replace,
};

/// The caller validates the content (`bytes` is already the format it chose to save); this owner
/// only guarantees the destination: a native-selected absolute path, published atomically.
pub(super) fn write(
    path: &Path,
    bytes: &[u8],
    check: impl Fn() -> Result<(), ServiceError>,
) -> Result<String, ServiceError> {
    if !path.is_absolute() || path.to_str().is_none_or(|path| path.len() > 4096) {
        return Err(errors::invalid());
    }
    let parent = path.parent().ok_or_else(errors::invalid)?;
    let name = path.file_name().ok_or_else(errors::invalid)?;
    let label = name
        .to_str()
        .filter(|name| name.chars().count() <= 256)
        .ok_or_else(errors::invalid)?
        .to_owned();
    let chain = DirectoryChain::capture(parent)?;
    let before = match path.symlink_metadata() {
        Ok(_) => Some(CheckedFile::open(
            parent,
            Path::new(name),
            usize::MAX,
            None,
        )?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(errors::invalid()),
    };
    check()?;
    let temporary = format!(".studio-export-{}", uuid::Uuid::new_v4());
    let owned = OwnedFile::create(parent, Path::new(&temporary), bytes)?;
    let result = (|| {
        let identity = Identity::of(
            &owned
                .path()
                .symlink_metadata()
                .map_err(|_| errors::invalid())?,
        )?;
        chain.verify()?;
        owned.verify()?;
        check()?;
        if let Some(before) = before {
            before.verify()?;
            std::fs::rename(owned.path(), path).map_err(|_| errors::unavailable())?;
        } else {
            no_replace::publish(owned.path(), path)?;
        }
        chain.verify()?;
        let result = CheckedFile::open(parent, Path::new(name), bytes.len(), Some(bytes.len()))?;
        if Identity::of(&path.symlink_metadata().map_err(|_| errors::invalid())?)? != identity {
            return Err(errors::invalid());
        }
        result.verify()?;
        exec_domain::fs::sync_parent_directory(parent);
        check()?;
        Ok(label)
    })();
    let cleanup = owned.remove_after_settlement();
    result.and_then(|label| cleanup.map(|()| label))
}
