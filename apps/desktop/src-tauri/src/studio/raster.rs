//! ImageIO validates supported raster bytes without decoding a full pixel buffer.
#[cfg(target_os = "macos")]
mod image_io;
#[cfg(target_os = "macos")]
pub(crate) use image_io::{clipboard_png, inspect};

pub(crate) struct Raster {
    pub(crate) ext: &'static str,
    pub(crate) width: u64,
    pub(crate) height: u64,
}

pub(crate) fn extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn inspect(_bytes: &[u8]) -> Result<Raster, exec_domain::reliability::ServiceError> {
    Err(super::host::errors::unavailable())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn clipboard_png() -> Result<Vec<u8>, exec_domain::reliability::ServiceError> {
    Err(super::host::errors::unavailable())
}
