//! Derived asset storage paths, recipe rules, atomic file helpers, and failure markers.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::studio::manifest::{sha1_hex, MediaKind};

pub const MAX_FAILED_MARKER_BYTES: usize = 16 * 1024;
const PROXY_MAX_LONGEST_SIDE: u64 = 1_920;
const PROXY_MAX_BITRATE_KBPS: u64 = 40_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum DeriveRecipe {
    #[serde(rename = "poster-v1")]
    PosterV1,
    #[serde(rename = "peaks-v1")]
    PeaksV1,
    #[serde(rename = "sprite-v1")]
    SpriteV1,
    #[serde(rename = "proxy-v1")]
    ProxyV1,
}

impl DeriveRecipe {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PosterV1 => "poster-v1",
            Self::PeaksV1 => "peaks-v1",
            Self::SpriteV1 => "sprite-v1",
            Self::ProxyV1 => "proxy-v1",
        }
    }

    pub const fn primary_file(self) -> &'static str {
        match self {
            Self::PosterV1 => "poster-v1.jpg",
            Self::PeaksV1 => "peaks-v1.bin",
            Self::SpriteV1 => "sprite-v1.jpg",
            Self::ProxyV1 => "proxy-v1.mp4",
        }
    }

    pub const fn sibling_files(self) -> &'static [&'static str] {
        match self {
            Self::PosterV1 => &[],
            Self::PeaksV1 => &["peaks-v1.png"],
            Self::SpriteV1 => &["sprite-v1.json"],
            Self::ProxyV1 => &[],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeriveState {
    Missing,
    Queued,
    Ready,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HashDeriveStatus {
    pub poster: DeriveState,
    pub sprite: DeriveState,
    pub peaks: DeriveState,
    pub proxy: DeriveState,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProbeFacts {
    pub kind: MediaKind,
    pub duration_ms: u64,
    pub width: u64,
    pub height: u64,
    pub fps: Option<f64>,
    pub has_audio: bool,
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub rotation: u16,
    pub bitrate_kbps: Option<u64>,
    pub vfr: bool,
    pub bytes: u64,
}

pub fn derived_root(project_dir: &Path) -> PathBuf {
    project_dir.join("media").join("derived")
}

pub fn recipe_output_path(derived_root: &Path, hash: &str, recipe: DeriveRecipe) -> PathBuf {
    derived_root.join(hash).join(recipe.primary_file())
}

pub fn recipe_sibling_paths(derived_root: &Path, hash: &str, recipe: DeriveRecipe) -> Vec<PathBuf> {
    recipe
        .sibling_files()
        .iter()
        .map(|name| derived_root.join(hash).join(name))
        .collect()
}

pub fn failed_marker_path(derived_root: &Path, hash: &str, recipe: DeriveRecipe) -> PathBuf {
    derived_root
        .join(hash)
        .join(format!("{}.failed", recipe.as_str()))
}

pub fn needs_proxy(facts: &ProbeFacts) -> bool {
    facts.kind == MediaKind::Video
        && (facts.width.max(facts.height) > PROXY_MAX_LONGEST_SIDE
            || facts.vcodec.as_deref() == Some("hvc1")
            || facts
                .bitrate_kbps
                .is_some_and(|kbps| kbps > PROXY_MAX_BITRATE_KBPS)
            || facts.vfr)
}

pub fn recipes_for_media(facts: &ProbeFacts) -> Vec<DeriveRecipe> {
    match facts.kind {
        MediaKind::Video => {
            let mut recipes = vec![DeriveRecipe::PosterV1];
            if facts.has_audio {
                recipes.push(DeriveRecipe::PeaksV1);
            }
            recipes.push(DeriveRecipe::SpriteV1);
            if needs_proxy(facts) {
                recipes.push(DeriveRecipe::ProxyV1);
            }
            recipes
        }
        MediaKind::Audio => vec![DeriveRecipe::PeaksV1],
        MediaKind::Image => Vec::new(),
    }
}

pub fn allowed_derived_mime(file: &str) -> Option<&'static str> {
    match file {
        "poster-v1.jpg" | "sprite-v1.jpg" => Some("image/jpeg"),
        "sprite-v1.json" => Some("application/json"),
        "peaks-v1.bin" => Some("application/octet-stream"),
        "peaks-v1.png" => Some("image/png"),
        "proxy-v1.mp4" => Some("video/mp4"),
        _ => None,
    }
}

fn is_regular_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
}

pub fn recipe_status(derived_root: &Path, hash: &str, recipe: DeriveRecipe) -> DeriveState {
    if !sha1_hex(hash) {
        return DeriveState::Missing;
    }
    let primary_ok = is_regular_file(&recipe_output_path(derived_root, hash, recipe));
    let siblings_ok = recipe_sibling_paths(derived_root, hash, recipe)
        .iter()
        .all(|path| is_regular_file(path));
    if primary_ok && siblings_ok {
        return DeriveState::Ready;
    }
    if is_regular_file(&failed_marker_path(derived_root, hash, recipe)) {
        return DeriveState::Failed;
    }
    DeriveState::Missing
}

pub fn status_for_hash(derived_root: &Path, hash: &str) -> HashDeriveStatus {
    HashDeriveStatus {
        poster: recipe_status(derived_root, hash, DeriveRecipe::PosterV1),
        sprite: recipe_status(derived_root, hash, DeriveRecipe::SpriteV1),
        peaks: recipe_status(derived_root, hash, DeriveRecipe::PeaksV1),
        proxy: recipe_status(derived_root, hash, DeriveRecipe::ProxyV1),
    }
}

pub fn write_atomic_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing parent"))?;
    fs::create_dir_all(parent)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid filename"))?;
    let part = parent.join(format!(".{name}.{}.part", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut file = options.open(&part)?;
    let write_res = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    if let Err(err) = fs::rename(&part, path) {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    exec_domain::fs::sync_parent_directory(parent);
    Ok(())
}

pub fn write_failed_marker(
    derived_root: &Path,
    hash: &str,
    recipe: DeriveRecipe,
    stderr_tail: &str,
) -> std::io::Result<()> {
    let bounded = tail_utf8(stderr_tail, MAX_FAILED_MARKER_BYTES);
    write_atomic_file(
        &failed_marker_path(derived_root, hash, recipe),
        bounded.as_bytes(),
    )
}

fn tail_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}
