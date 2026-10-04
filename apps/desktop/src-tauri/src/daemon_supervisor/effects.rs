//! The few user-visible operating system effects retained by the desktop shell.

use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use exec_daemon::client::ShellEffectResponder;
use exec_daemon::wire::{WireShellEffect, WireShellEffectResult};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const SAVE_DIALOG_WAIT: Duration = Duration::from_secs(110);

pub(super) struct DesktopEffects {
    app: AppHandle,
}

impl DesktopEffects {
    pub(super) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl ShellEffectResponder for DesktopEffects {
    fn execute(&self, effect: WireShellEffect) -> WireShellEffectResult {
        match effect {
            WireShellEffect::CopyWorkspaceEntry { path, is_directory } => {
                copy_to_clipboard(Path::new(&path), is_directory)
            }
            WireShellEffect::TrashWorkspaceEntry { path, is_directory } => {
                move_to_trash(Path::new(&path), is_directory)
            }
            WireShellEffect::ChooseArtifactSavePath { suggested_name } => {
                choose_save_path(&self.app, &suggested_name)
            }
            WireShellEffect::OpenLocalPath { path } => open_local_path(&path),
            WireShellEffect::RevealLocalPath { path } => {
                tauri_plugin_opener::reveal_item_in_dir(path)
                    .map(|_| WireShellEffectResult::Completed)
                    .unwrap_or(WireShellEffectResult::Failed)
            }
        }
    }
}

/// Open a daemon-authorized path with its default application. Windows goes
/// through `ShellExecuteW` so the path is never reparsed as `cmd.exe` arguments.
fn open_local_path(path: &str) -> WireShellEffectResult {
    #[cfg(target_os = "windows")]
    let opened = crate::windows_shell::open_path(std::ffi::OsStr::new(path)).is_ok();
    #[cfg(not(target_os = "windows"))]
    let opened = tauri_plugin_opener::open_path(path, None::<&str>).is_ok();
    if opened {
        WireShellEffectResult::Completed
    } else {
        WireShellEffectResult::Failed
    }
}

fn choose_save_path(app: &AppHandle, suggested_name: &str) -> WireShellEffectResult {
    let (sender, receiver) = mpsc::sync_channel(1);
    app.dialog()
        .file()
        .set_title("Save a copy")
        .set_file_name(suggested_name)
        .save_file(move |path| {
            let _ = sender.send(path.and_then(|path| path.into_path().ok()));
        });
    match receiver.recv_timeout(SAVE_DIALOG_WAIT) {
        Ok(path) => WireShellEffectResult::ChosenPath {
            path: path.map(|path| path.to_string_lossy().into_owned()),
        },
        Err(_) => WireShellEffectResult::Unavailable,
    }
}

#[cfg(target_os = "macos")]
fn copy_to_clipboard(path: &Path, is_directory: bool) -> WireShellEffectResult {
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSURL};

    let url = if is_directory {
        NSURL::from_directory_path(path)
    } else {
        NSURL::from_file_path(path)
    };
    let Some(url) = url else {
        return WireShellEffectResult::Failed;
    };
    let item = ProtocolObject::<dyn NSPasteboardWriting>::from_retained(url);
    let items = NSArray::from_retained_slice(&[item]);
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    if pasteboard.writeObjects(&items) {
        WireShellEffectResult::Completed
    } else {
        WireShellEffectResult::Failed
    }
}

#[cfg(not(target_os = "macos"))]
fn copy_to_clipboard(_path: &Path, _is_directory: bool) -> WireShellEffectResult {
    WireShellEffectResult::Unavailable
}

#[cfg(target_os = "macos")]
fn move_to_trash(path: &Path, is_directory: bool) -> WireShellEffectResult {
    use objc2_foundation::{NSFileManager, NSURL};

    let url = if is_directory {
        NSURL::from_directory_path(path)
    } else {
        NSURL::from_file_path(path)
    };
    let Some(url) = url else {
        return WireShellEffectResult::Failed;
    };
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map(|_| WireShellEffectResult::Completed)
        .unwrap_or(WireShellEffectResult::Failed)
}

#[cfg(not(target_os = "macos"))]
fn move_to_trash(_path: &Path, _is_directory: bool) -> WireShellEffectResult {
    WireShellEffectResult::Unavailable
}
