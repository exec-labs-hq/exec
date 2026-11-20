//! Extension and MIME classification helpers for image, video, and audio media.
use std::path::Path;

use super::{AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS};

pub(crate) const UNSUPPORTED_VIDEO_EXTENSIONS: &[&str] = &[
    "webm", "mkv", "avi", "flv", "wmv", "ogv", "3gp", "ts", "mts", "m2ts",
];

pub(crate) const ALL_IMPORT_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "hif", "avif", "tiff", "tif", "bmp",
    "mp4", "mov", "m4v", "m4a", "mp3", "wav", "aac", "aiff",
];

pub(crate) fn mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "mp4" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "m4v" => Some("video/x-m4v"),
        "m4a" => Some("audio/mp4"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "aac" => Some("audio/aac"),
        "aiff" => Some("audio/aiff"),
        _ => None,
    }
}

fn has_ext_in(path: &Path, list: &[&str]) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| list.iter().any(|allowed| ext.eq_ignore_ascii_case(allowed)))
}

pub(crate) fn has_supported_image_extension(path: &Path) -> bool {
    has_ext_in(path, IMAGE_EXTENSIONS)
}

pub(crate) fn has_supported_video_extension(path: &Path) -> bool {
    has_ext_in(path, VIDEO_EXTENSIONS)
}

pub(crate) fn has_supported_audio_extension(path: &Path) -> bool {
    has_ext_in(path, AUDIO_EXTENSIONS)
}

pub(crate) fn is_unsupported_video_extension(path: &Path) -> bool {
    has_ext_in(path, UNSUPPORTED_VIDEO_EXTENSIONS)
}

pub(crate) fn is_icloud_placeholder(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("icloud"))
}

pub(crate) fn is_icloud_image_placeholder(path: &Path) -> bool {
    is_icloud_placeholder(path)
        && path
            .file_stem()
            .map(Path::new)
            .is_some_and(has_supported_image_extension)
}
