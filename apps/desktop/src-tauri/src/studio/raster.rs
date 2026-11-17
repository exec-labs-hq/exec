//! ImageIO validates and normalizes raster bytes with bounded dimensions and memory.
#[cfg(not(target_os = "macos"))]
use std::borrow::Cow;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;

use exec_domain::reliability::ServiceError;

#[cfg(target_os = "macos")]
pub(crate) mod image_io;
#[cfg(target_os = "macos")]
pub(crate) use image_io::{
    clipboard_file_paths, clipboard_png_for_import, downscale_reference, inspect, prepare_import,
    prepare_import_cancellable, TRANSCODE_PERMITS,
};

use super::media_registry::{MAX_FILE_MIB, MAX_IMAGE_MP};

pub(crate) struct Raster {
    pub(crate) ext: &'static str,
    pub(crate) width: u64,
    pub(crate) height: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum RasterError {
    FileTooLarge { bytes: u64 },
    ConvertedTooLarge,
    DimensionsTooLarge { width: u64, height: u64 },
    UnsupportedFormat,
    CloudFileNotDownloaded,
    UnreadableFile,
    Busy,
    Cancelled,
}

impl RasterError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::FileTooLarge { .. } => "file_too_large",
            Self::ConvertedTooLarge => "converted_too_large",
            Self::DimensionsTooLarge { .. } => "dimensions_too_large",
            Self::UnsupportedFormat => "unsupported_format",
            Self::CloudFileNotDownloaded => "cloud_not_downloaded",
            Self::UnreadableFile => "unreadable_file",
            Self::Busy => "busy",
            Self::Cancelled => "cancelled",
        }
    }

    pub(crate) fn into_service_error(self) -> ServiceError {
        match self {
            Self::FileTooLarge { .. } => ServiceError::new(
                "file_too_large",
                format!("This image exceeds the {MAX_FILE_MIB} MB maximum limit."),
                false,
            ),
            Self::ConvertedTooLarge => ServiceError::new(
                "converted_too_large",
                format!("Converting this image for Canvas exceeded the {MAX_FILE_MIB} MB limit."),
                false,
            ),
            Self::DimensionsTooLarge { .. } => ServiceError::new(
                "dimensions_too_large",
                format!("This image exceeds the {MAX_IMAGE_MP} MP maximum resolution."),
                false,
            ),
            Self::UnsupportedFormat => ServiceError::new(
                "unsupported_format",
                "This image format is not supported.",
                false,
            ),
            Self::CloudFileNotDownloaded => ServiceError::new(
                "cloud_not_downloaded",
                "This image is stored in iCloud and has not been downloaded to this Mac yet.",
                false,
            ),
            Self::UnreadableFile => ServiceError::new(
                "unreadable_file",
                "This image file could not be read.",
                false,
            ),
            Self::Busy => super::host::errors::busy(),
            Self::Cancelled => super::host::errors::unavailable(),
        }
    }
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

const ISOBMFF_IMAGE_BRANDS: &[&[u8; 4]] = &[
    b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1",
    b"miaf", b"avif", b"avis", b"avio",
];

fn has_isobmff_image_brand(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let raw_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let end = match raw_size {
        0 => bytes.len(),
        1..=11 => return false,
        size => size.min(bytes.len()),
    };
    let is_image_brand =
        |chunk: &[u8]| chunk.len() == 4 && ISOBMFF_IMAGE_BRANDS.iter().any(|brand| *brand == chunk);
    if is_image_brand(&bytes[8..12]) {
        return true;
    }
    end >= 20 && bytes[16..end].chunks_exact(4).any(is_image_brand)
}

/// Rejects non-image containers in O(1) from a small header prefix before reading up to 100 MiB.
pub(crate) fn has_supported_image_magic(bytes: &[u8]) -> bool {
    if extension(bytes).is_some() {
        return true;
    }
    if bytes.starts_with(b"II*\0")
        || bytes.starts_with(b"MM\0*")
        || bytes.starts_with(b"II+\0")
        || bytes.starts_with(b"MM\0+")
    {
        return true;
    }
    if bytes.len() >= 14 && bytes.starts_with(b"BM") {
        return true;
    }
    has_isobmff_image_brand(bytes)
}

#[cfg(not(target_os = "macos"))]
pub(crate) static TRANSCODE_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
#[cfg(not(target_os = "macos"))]
pub(crate) fn inspect(_bytes: &[u8]) -> Result<Raster, ServiceError> {
    Err(super::host::errors::unavailable())
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn prepare_import(_bytes: &[u8]) -> Result<Cow<'_, [u8]>, RasterError> {
    Err(RasterError::UnreadableFile)
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn prepare_import_cancellable(
    _bytes: &[u8],
    _cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Cow<'_, [u8]>, RasterError> {
    Err(RasterError::UnreadableFile)
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn clipboard_png_for_import(
    _cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    Err(RasterError::UnreadableFile)
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn clipboard_file_paths() -> Result<Option<Result<Vec<PathBuf>, usize>>, ServiceError> {
    Ok(None)
}
#[cfg(not(target_os = "macos"))]
pub(crate) fn downscale_reference(
    _bytes: &[u8],
    _max_bytes: usize,
) -> Result<(Vec<u8>, &'static str), ServiceError> {
    Err(super::host::errors::unavailable())
}

#[cfg(all(test, target_os = "macos"))]
mod edge_case_tests;
#[cfg(all(test, target_os = "macos"))]
mod tests;
