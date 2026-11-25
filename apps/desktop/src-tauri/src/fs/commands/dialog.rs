use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::reliability::ServiceError;

const MAX_PICKED_FOLDERS: usize = 64;
static PICKED_FOLDERS: LazyLock<Mutex<VecDeque<PathBuf>>> =
    LazyLock::new(|| Mutex::new(VecDeque::new()));
fn normalize_folder_key(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return None;
    }
    if let Ok(meta) = path.symlink_metadata() {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return None;
        }
    }
    Some(path.canonicalize().unwrap_or_else(|_| path.to_path_buf()))
}

fn record_picked_folder(path: &Path) {
    let Some(key) = normalize_folder_key(path) else {
        return;
    };
    let mut guard = PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.retain(|existing| existing != &key);
    if guard.len() >= MAX_PICKED_FOLDERS {
        guard.pop_front();
    }
    guard.push_back(key);
}

pub(crate) fn is_picked_folder_granted(path: &Path) -> bool {
    let Some(key) = normalize_folder_key(path) else {
        return false;
    };
    PICKED_FOLDERS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .any(|existing| existing == &key)
}

#[cfg(test)]
pub(crate) fn grant_picked_folder_for_test(path: &Path) {
    record_picked_folder(path);
}
/// Opens the operating system's folder chooser. Picking does not grant broad
/// webview filesystem access: the selected path must still be registered as a
/// repository before `read_dir` accepts it.
#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    title: Option<String>,
) -> Result<Option<String>, ServiceError> {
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
        record_picked_folder(Path::new(folder));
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
