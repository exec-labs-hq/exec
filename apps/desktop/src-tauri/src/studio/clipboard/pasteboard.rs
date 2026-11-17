//! The macOS general pasteboard: one bounded snapshot with a stable change count, one write.
pub(super) struct Snapshot {
    pub(super) html: Option<String>,
    /// A PNG or TIFF is available for the existing image import owner.
    pub(super) image: bool,
}

/// Recognized scene payloads only; arbitrary HTML is never interpreted.
pub(super) fn is_scene(html: &str) -> bool {
    (html.contains("(figma)") && html.contains("(figmeta)")) || html.contains("(openpencil)")
}

#[cfg(target_os = "macos")]
pub(in crate::studio) use mac::GENERAL_PASTEBOARD;
#[cfg(target_os = "macos")]
pub(super) use mac::{read, write};
#[cfg(not(target_os = "macos"))]
pub(super) fn read() -> Result<Snapshot, exec_domain::reliability::ServiceError> {
    Err(crate::studio::host::errors::unavailable())
}
#[cfg(not(target_os = "macos"))]
pub(super) fn write(
    _html: &str,
    _text: &str,
) -> Result<(), exec_domain::reliability::ServiceError> {
    Err(crate::studio::host::errors::unavailable())
}

#[cfg(target_os = "macos")]
pub(super) mod mac {
    use std::sync::Mutex;

    use exec_domain::reliability::ServiceError;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypePNG, NSPasteboardTypeString,
        NSPasteboardTypeTIFF,
    };
    use objc2_foundation::NSString;

    use super::Snapshot;
    use crate::studio::{
        clipboard::MAX_HTML, host::errors,
        raster::image_io::pasteboard_files::pasteboard_has_image_file,
    };

    // One pasteboard transaction at a time across copy, paste, and image/file reads.
    pub(in crate::studio) static GENERAL_PASTEBOARD: Mutex<()> = Mutex::new(());

    pub(in crate::studio::clipboard) fn read() -> Result<Snapshot, ServiceError> {
        let _guard = GENERAL_PASTEBOARD.try_lock().map_err(|_| errors::busy())?;
        objc2::rc::autoreleasepool(|_| read_from(&NSPasteboard::generalPasteboard()))
    }

    pub(in crate::studio::clipboard) fn write(html: &str, text: &str) -> Result<(), ServiceError> {
        let _guard = GENERAL_PASTEBOARD.try_lock().map_err(|_| errors::busy())?;
        objc2::rc::autoreleasepool(|_| write_to(&NSPasteboard::generalPasteboard(), html, text))
    }

    pub(in crate::studio::clipboard) fn read_from(
        pasteboard: &NSPasteboard,
    ) -> Result<Snapshot, ServiceError> {
        let before = pasteboard.changeCount();
        let types = pasteboard.types();
        let has = |name: &NSString| {
            types
                .as_ref()
                .is_some_and(|types| types.iter().any(|item| item.isEqualToString(name)))
        };
        let (html_type, png, tiff) = unsafe {
            (
                NSPasteboardTypeHTML,
                NSPasteboardTypePNG,
                NSPasteboardTypeTIFF,
            )
        };
        // Finder places a decoy file-icon TIFF alongside `public.file-url` for every copied file
        // (including PDFs/folders). When file URLs are present, route to image import only if at
        // least one URL is a supported image extension; never fall back to Finder's icon TIFF.
        let image = match pasteboard_has_image_file(pasteboard)? {
            Some(has_image) => has_image,
            None => has(png) || has(tiff),
        };
        let html = if has(html_type) {
            let data = pasteboard
                .dataForType(html_type)
                .ok_or_else(errors::invalid)?;
            if data.len() > MAX_HTML {
                return Err(errors::too_large());
            }
            let bytes = data.to_vec();
            Some(String::from_utf8(bytes).map_err(|_| errors::invalid())?)
        } else {
            None
        };
        if pasteboard.changeCount() != before {
            return Err(errors::invalid());
        }
        Ok(Snapshot { html, image })
    }

    pub(in crate::studio::clipboard) fn write_to(
        pasteboard: &NSPasteboard,
        html: &str,
        text: &str,
    ) -> Result<(), ServiceError> {
        pasteboard.clearContents();
        let wrote = unsafe {
            pasteboard.setString_forType(&NSString::from_str(html), NSPasteboardTypeHTML)
                && pasteboard.setString_forType(&NSString::from_str(text), NSPasteboardTypeString)
        };
        if wrote {
            Ok(())
        } else {
            Err(errors::unavailable())
        }
    }
}
