//! Pasteboard image extraction: Finder file URLs (`public.file-url`) and bitmap PNG/TIFF payloads.
use std::path::PathBuf;

use exec_domain::reliability::ServiceError;
use objc2_app_kit::{
    NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypePNG, NSPasteboardTypeTIFF,
};
use objc2_foundation::NSURL;

use super::{encode, Source};
use crate::studio::{
    clipboard::pasteboard::GENERAL_PASTEBOARD,
    host::errors,
    media_registry::{
        has_supported_image_extension, is_icloud_image_placeholder, MAX_FILE_BYTES,
        MAX_IMPORT_FILES, MAX_PATH_BYTES, MAX_PICKER_PATHS,
    },
    raster::RasterError,
};

/// Returns `Ok(None)` when no file URLs are on the pasteboard (screenshot/bitmap copy),
/// `Ok(Some(Ok(paths)))` for `1..=MAX_IMPORT_FILES` file URLs, or `Ok(Some(Err(count)))` above that.
pub(crate) fn clipboard_file_paths() -> Result<Option<Result<Vec<PathBuf>, usize>>, ServiceError> {
    let _guard = GENERAL_PASTEBOARD.try_lock().map_err(|_| errors::busy())?;
    objc2::rc::autoreleasepool(|_| file_paths_from(&NSPasteboard::generalPasteboard()))
}

/// Returns `Ok(None)` when no `public.file-url` item is present on `pasteboard`, `Ok(Some(true))`
/// when at least one file URL resolves to a supported image (or iCloud image stub), and
/// `Ok(Some(false))` when file URLs exist (e.g. a Finder-copied PDF or folder) and none are images.
pub(crate) fn pasteboard_has_image_file(
    pasteboard: &NSPasteboard,
) -> Result<Option<bool>, ServiceError> {
    let before = pasteboard.changeCount();
    let Some(items) = pasteboard.pasteboardItems() else {
        return Ok(None);
    };
    let file_url_type = unsafe { NSPasteboardTypeFileURL };
    let mut saw_file_url = false;
    let mut matched = false;
    for item in items.iter().take(MAX_PICKER_PATHS) {
        let Some(raw) = item.stringForType(file_url_type) else {
            continue;
        };
        saw_file_url = true;
        if let Some(path) = resolve_file_url(&raw) {
            let not_directory = path
                .symlink_metadata()
                .ok()
                .is_none_or(|meta| !meta.is_dir());
            if not_directory
                && (has_supported_image_extension(&path) || is_icloud_image_placeholder(&path))
            {
                matched = true;
                break;
            }
        }
    }
    if pasteboard.changeCount() != before {
        return Err(errors::invalid());
    }
    Ok(saw_file_url.then_some(matched))
}

pub(crate) fn file_paths_from(
    pasteboard: &NSPasteboard,
) -> Result<Option<Result<Vec<PathBuf>, usize>>, ServiceError> {
    let before = pasteboard.changeCount();
    let Some(items) = pasteboard.pasteboardItems() else {
        return Ok(None);
    };
    let file_url_type = unsafe { NSPasteboardTypeFileURL };
    let mut raw_urls = Vec::new();
    for item in items.iter().take(MAX_PICKER_PATHS) {
        if let Some(url_string) = item.stringForType(file_url_type) {
            raw_urls.push(url_string);
        }
    }
    if pasteboard.changeCount() != before {
        return Err(errors::invalid());
    }
    if raw_urls.is_empty() {
        return Ok(None);
    }
    if raw_urls.len() > MAX_IMPORT_FILES {
        return Ok(Some(Err(raw_urls.len())));
    }
    let mut paths = Vec::with_capacity(raw_urls.len());
    for raw in &raw_urls {
        paths.push(resolve_file_url(raw).ok_or_else(errors::invalid)?);
    }
    if pasteboard.changeCount() != before {
        return Err(errors::invalid());
    }
    Ok(Some(Ok(paths)))
}

fn resolve_file_url(raw: &objc2_foundation::NSString) -> Option<PathBuf> {
    let url = NSURL::URLWithString(raw)?;
    if !url.isFileURL() {
        return None;
    }
    // Finder places APFS file reference URLs (`file:///.file/id=...`) on the pasteboard;
    // `filePathURL()` resolves them to canonical POSIX file URLs and returns None if unlinked.
    let resolved = url.filePathURL()?;
    let ns_path = resolved.path()?;
    let path_str = ns_path.to_string();
    if path_str.is_empty() || path_str.len() > MAX_PATH_BYTES {
        return None;
    }
    Some(PathBuf::from(path_str))
}

pub(crate) fn clipboard_png_for_import(
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    if cancelled() {
        return Err(RasterError::Cancelled);
    }
    let _guard = GENERAL_PASTEBOARD
        .try_lock()
        .map_err(|_| RasterError::Busy)?;
    objc2::rc::autoreleasepool(|_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        let before = pasteboard.changeCount();
        let (data, png) = if let Some(data) = pasteboard.dataForType(unsafe { NSPasteboardTypePNG })
        {
            (data, true)
        } else {
            (
                pasteboard
                    .dataForType(unsafe { NSPasteboardTypeTIFF })
                    .ok_or(RasterError::UnreadableFile)?,
                false,
            )
        };
        if data.is_empty() {
            return Err(RasterError::UnreadableFile);
        }
        if data.len() > MAX_FILE_BYTES {
            return Err(RasterError::FileTooLarge {
                bytes: data.len() as u64,
            });
        }
        let bytes = data.to_vec();
        if before != pasteboard.changeCount() || bytes.len() != data.len() {
            return Err(RasterError::UnreadableFile);
        }
        let source = Source::new(&bytes)?;
        source.dimensions_checked()?;
        let uti = source.type_name()?;
        if png {
            return (uti == "public.png")
                .then_some(bytes)
                .ok_or(RasterError::UnreadableFile);
        }
        if uti != "public.tiff" {
            return Err(RasterError::UnsupportedFormat);
        }
        encode::png_checked(&source, cancelled)
    })
}
