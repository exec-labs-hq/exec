//! Extension, size-cap, and MIME classification helpers for image, video, and audio media.
use std::path::Path;

pub(crate) const MAX_FILE_MIB: u64 = 100;
pub(crate) const MAX_FILE_BYTES: usize = (MAX_FILE_MIB as usize) * 1024 * 1024;
pub(crate) const MAX_AUDIO_MIB: u64 = 512;
pub(crate) const MAX_AUDIO_BYTES: u64 = MAX_AUDIO_MIB * 1024 * 1024;
pub(crate) const MAX_VIDEO_MIB: u64 = 8_192;
pub(crate) const MAX_VIDEO_BYTES: u64 = MAX_VIDEO_MIB * 1024 * 1024;
pub(crate) const MAX_IMAGE_MP: u64 = 64;
pub(crate) const MAX_IMAGE_PIXELS: u64 = MAX_IMAGE_MP * 1_000_000;
pub(crate) const MAX_IMAGE_SIDE: u64 = 16_384;
pub(crate) const MAX_IMPORT_FILES: usize = 64;
pub(crate) const MAX_PICKER_PATHS: usize = 1_024;
pub(crate) const MAX_PATH_BYTES: usize = 4_096;
pub(crate) const MAX_DISPLAY_NAME_CHARS: usize = 80;
pub(crate) const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "hif", "avif", "tiff", "tif", "bmp",
];
pub(crate) const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "m4v"];
pub(crate) const AUDIO_EXTENSIONS: &[&str] = &["m4a", "mp3", "wav", "aac", "aiff"];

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
