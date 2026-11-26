use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::reliability::ServiceError;

const MAX_PICKED_FOLDERS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PickedFolderPurpose {
    MotionImport,
    Export,
    General,
}

/// Device and inode of a picked directory, captured when the person picked it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DirIdentity {
    pub(crate) device: u64,
    pub(crate) inode: u64,
}

impl DirIdentity {
    /// Identity of the directory currently at `path` (symlinks not followed). `None` off Unix.
    pub(crate) fn of(path: &Path) -> Option<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let meta = path.symlink_metadata().ok()?;
            Some(Self {
                device: meta.dev(),
                inode: meta.ino(),
            })
        }
        #[cfg(not(unix))]
        {
            let _ = path;
            None
        }
    }

    /// Wire form for the Host request field `importSourceIdentity`.
    pub(crate) fn to_wire(self) -> serde_json::Value {
        serde_json::json!({"device": self.device.to_string(), "inode": self.inode.to_string()})
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PickedFolderGrant {
    path: PathBuf,
    purpose: PickedFolderPurpose,
    epoch: Option<u64>,
    identity: Option<DirIdentity>,
}

static PICKED_FOLDERS: LazyLock<Mutex<VecDeque<PickedFolderGrant>>> =
    LazyLock::new(|| Mutex::new(VecDeque::new()));

fn normalize_folder_key(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return None;
    }
    let meta = path.symlink_metadata().ok()?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return None;
    }
    path.canonicalize().ok()
}

fn purpose_from_title(title: Option<&str>) -> PickedFolderPurpose {
    let Some(raw) = title else {
        return PickedFolderPurpose::General;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("motion") {
        PickedFolderPurpose::MotionImport
    } else if lower.contains("export") {
        PickedFolderPurpose::Export
    } else {
        PickedFolderPurpose::General
    }
}

fn record_picked_folder_grant(path: &Path, purpose: PickedFolderPurpose, epoch: Option<u64>) {
    let Some(key) = normalize_folder_key(path) else {
        return;
    };
    let mut guard = PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.retain(|existing| !(existing.path == key && existing.purpose == purpose));
    if guard.len() >= MAX_PICKED_FOLDERS {
        guard.pop_front();
    }
    guard.push_back(PickedFolderGrant {
        identity: DirIdentity::of(&key),
        path: key,
        purpose,
        epoch,
    });
}

pub(crate) fn clear_picked_folders() {
    PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
}

pub(crate) fn is_picked_folder_granted(path: &Path) -> bool {
    let Some(key) = normalize_folder_key(path) else {
        return false;
    };
    PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .any(|existing| {
            existing.path == key
                && matches!(
                    existing.purpose,
                    PickedFolderPurpose::Export | PickedFolderPurpose::General
                )
        })
}

/// The identity bound to a live motion-import grant for `path`, or `None` when not granted.
/// The outer `Option` is the grant; the inner is the identity recorded at pick time.
pub(crate) fn picked_motion_folder_identity(
    path: &Path,
    current_epoch: Option<u64>,
) -> Option<Option<DirIdentity>> {
    let key = normalize_folder_key(path)?;
    PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .find(|existing| {
            if existing.path != key || existing.purpose != PickedFolderPurpose::MotionImport {
                return false;
            }
            match (existing.epoch, current_epoch) {
                (Some(granted), Some(current)) => granted == current,
                (Some(_), None) => false,
                (None, _) => true,
            }
        })
        .map(|existing| existing.identity)
}

#[cfg(test)]
pub(crate) fn grant_picked_folder_for_test(path: &Path) {
    record_picked_folder_grant(path, PickedFolderPurpose::Export, None);
}

#[cfg(test)]
pub(crate) fn grant_picked_motion_folder_for_test(path: &Path, epoch: Option<u64>) {
    record_picked_folder_grant(path, PickedFolderPurpose::MotionImport, epoch);
}
/// Opens the operating system's folder chooser. Picking does not grant broad
/// webview filesystem access: the selected path must still be registered as a
/// repository before `read_dir` accepts it.
#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    title: Option<String>,
) -> Result<Option<String>, ServiceError> {
    let purpose = purpose_from_title(title.as_deref());
    let epoch = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .map(|auth| auth.transition_epoch());
    let mut dialog = app.dialog().file();
    if let Some(title) = title.filter(|value| !value.trim().is_empty()) {
        dialog = dialog.set_title(title);
    }
    // Native dialogs run on the main event loop. The blocking API can prevent
    // that loop from delivering the selection callback, leaving the webview's
    // invoke pending forever. Bridge the non-blocking callback into this async
    // command instead, so selecting or cancelling always settles the promise.
    let (sender, receiver) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |path| {
        let result = path
            .map(|path| {
                path.into_path()
                    .map(|value| value.to_string_lossy().into_owned())
                    .map_err(|_| super::super::fs_error("The selected folder is unavailable."))
            })
            .transpose();
        let _ = sender.send(result);
    });

    let chosen = receiver.await.map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The folder picker closed unexpectedly.",
            true,
        )
    })??;
    if let Some(folder) = &chosen {
        record_picked_folder_grant(Path::new(folder), purpose, epoch);
    }
    Ok(chosen)
}

/// Opens the operating system's file chooser so the person can attach files and images to a prompt.
/// Only the chosen paths come back; nothing is read here. An attachment is read later, by the agent,
/// under the same rules as a path that was dropped on the prompt box.
#[tauri::command]
pub async fn pick_attachments(app: AppHandle) -> Result<Vec<String>, ServiceError> {
    // Same bridge as the folder picker: the blocking API can starve the main loop that delivers the
    // selection, so selecting or cancelling must settle this command through the callback.
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Add files and images")
        .pick_files(move |paths| {
            let result = paths
                .unwrap_or_default()
                .into_iter()
                .map(|path| {
                    path.into_path()
                        .map(|value| value.to_string_lossy().into_owned())
                        .map_err(|_| super::super::fs_error("A selected file is unavailable."))
                })
                .collect::<Result<Vec<_>, _>>();
            let _ = sender.send(result);
        });

    receiver.await.map_err(|_| {
        ServiceError::new("unavailable", "The file picker closed unexpectedly.", true)
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picked_folder_capability_requires_explicit_grant_and_rejects_symlinks_or_traversal() {
        let root = std::env::temp_dir().join(format!("exec-picked-dir-{}", uuid::Uuid::new_v4()));
        let real_dir = root.join("exports");
        std::fs::create_dir_all(&real_dir).unwrap();

        assert!(!is_picked_folder_granted(&real_dir));
        assert!(!is_picked_folder_granted(Path::new("relative/exports")));
        assert!(!is_picked_folder_granted(Path::new("/Users/alice/../etc")));

        grant_picked_folder_for_test(&real_dir);
        assert!(is_picked_folder_granted(&real_dir));

        #[cfg(unix)]
        {
            let link_dir = root.join("exports-link");
            std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();
            assert!(!is_picked_folder_granted(&link_dir));
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
