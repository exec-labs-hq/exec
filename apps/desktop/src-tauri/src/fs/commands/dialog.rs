use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::reliability::ServiceError;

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

    receiver.await.map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The folder picker closed unexpectedly.",
            true,
        )
    })?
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
