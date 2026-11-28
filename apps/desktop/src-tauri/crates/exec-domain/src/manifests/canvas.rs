//! Canvas manifest (`canvas.json`) contract written by the TypeScript project writer.
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;

pub use exec_mcp_protocol::canvas::project_id;

pub const FILE: &str = "canvas.json";
pub const MANIFEST_LIMIT: usize = 8 * 1024 * 1024;
pub const IMAGE_MAX_BYTES: u64 = 100 * 1024 * 1024;
pub const AUDIO_MAX_BYTES: u64 = 512 * 1024 * 1024;
pub const VIDEO_MAX_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const MAX_DIMENSION: u64 = 16_384;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    #[default]
    Image,
    Video,
    Audio,
}

impl MediaKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
            Self::Audio => "audio",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Presentation {
    Sketch,
}

fn deserialize_presentation<'de, D: Deserializer<'de>>(
    source: D,
) -> Result<Option<Presentation>, D::Error> {
    Presentation::deserialize(source).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u64,
    #[serde(default, deserialize_with = "deserialize_presentation")]
    pub presentation: Option<Presentation>,
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub engine: String,
    pub root: String,
    pub pages: Vec<Page>,
    pub media: Vec<Media>,
    #[serde(default)]
    pub timeline: Option<serde_json::Value>,
}

#[derive(Deserialize)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub file: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub hash: String,
    pub ext: String,
    pub mime: String,
    pub bytes: u64,
    #[serde(default)]
    pub width: u64,
    #[serde(default)]
    pub height: u64,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<MediaKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_audio: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vfr: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u64>,
}

impl Media {
    pub fn resolved_kind(&self) -> MediaKind {
        self.kind.unwrap_or(MediaKind::Image)
    }

    pub fn image(
        hash: String,
        ext: String,
        mime: String,
        bytes: u64,
        width: u64,
        height: u64,
        source: String,
    ) -> Self {
        Self {
            hash,
            ext,
            mime,
            bytes,
            width,
            height,
            source,
            kind: Some(MediaKind::Image),
            duration_ms: None,
            fps: None,
            has_audio: None,
            codec: None,
            rotation: None,
            vfr: None,
            bitrate_kbps: None,
        }
    }
}

/// The full structural validation every reader applies after a successful parse.
pub fn manifest_is_valid(manifest: &Manifest) -> bool {
    if !matches!(
        (manifest.schema, manifest.presentation),
        (1, None) | (2, Some(Presentation::Sketch)) | (3, None)
    ) || manifest.engine != "exec-studio@1"
        || !project_id(&manifest.id)
        || manifest.title.trim().is_empty()
        || manifest.title.chars().count() > 256
        || manifest.pages.is_empty()
        || manifest.pages.len() > 1_000
        || chrono::DateTime::parse_from_rfc3339(&manifest.created_at).is_err()
        || manifest.root.is_empty()
        || manifest.root.len() > 128
    {
        return false;
    }
    let mut ids = HashSet::from([manifest.root.as_str()]);
    if manifest.schema == 2 && manifest.pages.len() != 1 {
        return false;
    }
    let mut files = HashSet::new();
    for page in &manifest.pages {
        if page.id.is_empty()
            || page.id.len() > 128
            || page.name.is_empty()
            || page.name.chars().count() > 256
            || !page.file.starts_with("pages/")
            || !persisted_file(&page.file)
            || !ids.insert(page.id.as_str())
            || !files.insert(page.file.as_str())
        {
            return false;
        }
    }
    let mut hashes = HashSet::new();
    manifest
        .media
        .iter()
        .all(|media| media_entry_is_valid(media) && hashes.insert(media.hash.as_str()))
}

fn media_entry_is_valid(media: &Media) -> bool {
    let Some(ext_kind) = media_reference(&media.hash, &media.ext) else {
        return false;
    };
    if media.resolved_kind() != ext_kind {
        return false;
    }
    if !matches!(media.source.as_str(), "imported" | "generated" | "derived")
        || media.mime.is_empty()
        || media.mime.len() > 256
        || media.bytes > max_bytes_for_kind(ext_kind)
    {
        return false;
    }
    let dims_ok = match ext_kind {
        MediaKind::Image | MediaKind::Video => {
            (1..=MAX_DIMENSION).contains(&media.width)
                && (1..=MAX_DIMENSION).contains(&media.height)
        }
        MediaKind::Audio => media.width <= MAX_DIMENSION && media.height <= MAX_DIMENSION,
    };
    if !dims_ok {
        return false;
    }
    if media
        .fps
        .is_some_and(|fps| !fps.is_finite() || fps <= 0.0 || fps > 1_000.0)
    {
        return false;
    }
    if media
        .rotation
        .is_some_and(|rot| !matches!(rot, 0 | 90 | 180 | 270))
    {
        return false;
    }
    if media
        .codec
        .as_deref()
        .is_some_and(|codec| codec.is_empty() || codec.len() > 64)
    {
        return false;
    }
    true
}

pub const fn max_bytes_for_kind(kind: MediaKind) -> u64 {
    match kind {
        MediaKind::Image => IMAGE_MAX_BYTES,
        MediaKind::Audio => AUDIO_MAX_BYTES,
        MediaKind::Video => VIDEO_MAX_BYTES,
    }
}

pub fn sha1_hex(hash: &str) -> bool {
    hash.len() == 40
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn image_reference(hash: &str, ext: &str) -> bool {
    sha1_hex(hash) && matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "gif")
}

pub fn video_reference(hash: &str, ext: &str) -> bool {
    sha1_hex(hash) && matches!(ext, "mp4" | "mov" | "m4v")
}

pub fn audio_reference(hash: &str, ext: &str) -> bool {
    sha1_hex(hash) && matches!(ext, "m4a" | "mp3" | "wav" | "aac" | "aiff")
}

pub fn media_reference(hash: &str, ext: &str) -> Option<MediaKind> {
    if !sha1_hex(hash) {
        return None;
    }
    if matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "gif") {
        Some(MediaKind::Image)
    } else if matches!(ext, "mp4" | "mov" | "m4v") {
        Some(MediaKind::Video)
    } else if matches!(ext, "m4a" | "mp3" | "wav" | "aac" | "aiff") {
        Some(MediaKind::Audio)
    } else {
        None
    }
}

/// A persisted project file: the manifest itself or `pages/<index>-<slug>.jsonl`.
pub fn persisted_file(value: &str) -> bool {
    if value == FILE {
        return true;
    }
    let Some(file) = value
        .strip_prefix("pages/")
        .and_then(|name| name.strip_suffix(".jsonl"))
    else {
        return false;
    };
    let Some((index, slug)) = file.split_once('-') else {
        return false;
    };
    (3..=6).contains(&index.len())
        && index.bytes().all(|byte| byte.is_ascii_digit())
        && !slug.is_empty()
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}
