//! User-paced selectors retain dialog capacity until their actual callback.
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

use super::{
    file_operations::Operation,
    host::errors,
    media_registry::{ALL_IMPORT_EXTENSIONS, IMAGE_EXTENSIONS, MAX_PICKER_PATHS, VIDEO_EXTENSIONS},
};

pub(super) type Selection = oneshot::Receiver<Result<Vec<PathBuf>, ServiceError>>;

/// What one native open dialog offers; every open dialog shares one bounded callback below.
struct Pick<'a> {
    title: &'static str,
    filter: &'static str,
    extensions: &'a [&'static str],
    single: bool,
}

/// What one native save dialog offers; every save dialog shares one bounded callback below.
pub(super) struct Save {
    title: &'static str,
    file_name: &'static str,
    filter: &'static str,
    extension: &'static str,
}

pub(super) const SAVE_PNG: Save = Save {
    title: "Export PNG",
    file_name: "canvas.png",
    filter: "PNG",
    extension: "png",
};

pub(super) const SAVE_FIG: Save = Save {
    title: "Export Figma file",
    file_name: "canvas.fig",
    filter: "Figma",
    extension: "fig",
};

#[derive(Clone, Copy)]
pub(crate) enum ImageDialog {
    Import,
    ImportTimeline,
    Replace,
    Fill,
}

pub(super) fn pick_images(
    app: &AppHandle,
    operation: Arc<Operation>,
    mode: ImageDialog,
) -> Selection {
    let canvas_extensions;
    let (title, filter, extensions, single) = match mode {
        ImageDialog::Import => {
            canvas_extensions = [IMAGE_EXTENSIONS, VIDEO_EXTENSIONS].concat();
            (
                "Import media",
                "Images and video",
                canvas_extensions.as_slice(),
                false,
            )
        }
        ImageDialog::ImportTimeline => ("Import media", "Media", ALL_IMPORT_EXTENSIONS, false),
        ImageDialog::Replace => ("Replace image", "Images", IMAGE_EXTENSIONS, true),
        ImageDialog::Fill => ("Choose image fill", "Images", IMAGE_EXTENSIONS, true),
    };
    pick(
        app,
        operation,
        Pick {
            title,
            filter,
            extensions,
            single,
        },
    )
}

pub(super) fn pick_fig(app: &AppHandle, operation: Arc<Operation>) -> Selection {
    pick(
        app,
        operation,
        Pick {
            title: "Import Figma file",
            filter: "Figma",
            extensions: &["fig"],
            single: true,
        },
    )
}

fn pick(app: &AppHandle, operation: Arc<Operation>, pick: Pick<'_>) -> Selection {
    let single = pick.single;
    let (sender, receiver) = oneshot::channel();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let dialog = app
            .dialog()
            .file()
            .set_title(pick.title)
            .add_filter(pick.filter, pick.extensions);
        let callback = move |paths: Option<Vec<tauri_plugin_dialog::FilePath>>| {
            operation.selection_received();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let Some(paths) = paths else {
                    return Ok(Vec::new());
                };
                let cap = if single { 1 } else { MAX_PICKER_PATHS };
                if paths.is_empty() || paths.len() > cap {
                    return Err(errors::invalid());
                }
                paths
                    .into_iter()
                    .map(|path| path.into_path().map_err(|_| errors::invalid()))
                    .collect()
            }))
            .unwrap_or_else(|_| Err(errors::unavailable()));
            let _ = sender.send(result);
        };
        if single {
            dialog.pick_file(move |path| callback(path.map(|path| vec![path])));
        } else {
            dialog.pick_files(callback);
        }
    }));
    receiver
}

pub(super) fn save_file(app: &AppHandle, operation: Arc<Operation>, save: &Save) -> Selection {
    let (sender, receiver) = oneshot::channel();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        app.dialog()
            .file()
            .set_title(save.title)
            .set_file_name(save.file_name)
            .add_filter(save.filter, &[save.extension])
            .save_file(move |path| {
                operation.selection_received();
                let result =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| match path {
                        Some(path) => path
                            .into_path()
                            .map(|path| vec![path])
                            .map_err(|_| errors::invalid()),
                        None => Ok(Vec::new()),
                    }))
                    .unwrap_or_else(|_| Err(errors::unavailable()));
                let _ = sender.send(result);
            });
    }));
    receiver
}

pub(super) async fn selection(
    receiver: Selection,
    operation: &Operation,
) -> Result<Vec<PathBuf>, ServiceError> {
    tokio::select! {
        biased;
        _=operation.cancelled()=>Err(errors::unavailable()),
        selected=tokio::time::timeout(Duration::from_secs(600),receiver)=>match selected {
            Ok(Ok(Ok(paths))) if paths.is_empty()=>{operation.cancel();Err(errors::unavailable())},
            Ok(Ok(result))=>result,
            Ok(Err(_))=>{operation.selection_received();Err(errors::unavailable())},
            Err(_)=>Err(errors::timeout()),
        },
    }
}
