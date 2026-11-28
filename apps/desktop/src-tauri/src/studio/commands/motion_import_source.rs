//! Picked-folder resolution for `studio_motion_import`: the grant is bound to a directory identity.
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::errors_helper::refused_source;
use crate::fs::commands::dialog::{picked_motion_folder_identity, DirIdentity};
use crate::studio::file_io;

/// A granted motion-import folder and the identity the person picked.
#[derive(Clone, Debug)]
pub(super) struct PickedSource {
    pub(super) path: PathBuf,
    pub(super) identity: Option<DirIdentity>,
}

impl PickedSource {
    /// Host request field `importSourceIdentity` (`{device, inode}` as decimal strings), if known.
    pub(super) fn wire_identity(&self) -> Option<serde_json::Value> {
        self.identity.map(DirIdentity::to_wire)
    }

    /// Re-verifies that the path still names the picked directory. Blocking filesystem call.
    pub(super) fn recheck(&self) -> Result<(), ServiceError> {
        verify(&self.path, self.identity)
    }
}

fn verify(path: &Path, granted: Option<DirIdentity>) -> Result<(), ServiceError> {
    let meta = path.symlink_metadata().map_err(|_| refused_source())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(refused_source());
    }
    if cfg!(unix) && (granted.is_none() || DirIdentity::of(path) != granted) {
        return Err(refused_source());
    }
    Ok(())
}

/// Only a folder the native picker granted for motion import under the active session epoch,
/// and only while the same directory (not merely the same name) is still at that path.
pub(super) fn picked_source(
    requested: &Path,
    current_epoch: Option<u64>,
) -> Result<PickedSource, ServiceError> {
    if !requested.is_absolute() {
        return Err(refused_source());
    }
    let identity =
        picked_motion_folder_identity(requested, current_epoch).ok_or_else(refused_source)?;
    verify(requested, identity)?;
    let real = requested.canonicalize().map_err(|_| refused_source())?;
    let path = file_io::directory(&real, false).map_err(|_| refused_source())?;
    verify(&path, identity)?;
    Ok(PickedSource { path, identity })
}

pub(super) fn worktree_source(
    worktree: &Path,
    requested: &Path,
) -> Result<PickedSource, ServiceError> {
    if !requested.is_absolute() {
        return Err(refused_source());
    }
    let meta = requested.symlink_metadata().map_err(|_| refused_source())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(refused_source());
    }
    let canon_wt = worktree.canonicalize().map_err(|_| refused_source())?;
    let real = requested.canonicalize().map_err(|_| refused_source())?;
    if !real.starts_with(&canon_wt) {
        return Err(refused_source());
    }
    let path = file_io::directory(&real, false).map_err(|_| refused_source())?;
    let identity = DirIdentity::of(&path);
    verify(&path, identity)?;
    Ok(PickedSource { path, identity })
}
