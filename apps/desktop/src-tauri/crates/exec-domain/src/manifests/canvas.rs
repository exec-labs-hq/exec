//! Canvas manifest (`canvas.json`) contract written by the TypeScript project writer.
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;

pub const FILE: &str = "canvas.json";
pub const MANIFEST_LIMIT: usize = 8 * 1024 * 1024;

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
}

#[derive(Deserialize)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub file: String,
}

#[derive(Clone, Deserialize)]
pub struct Media {
    pub hash: String,
    pub ext: String,
    pub mime: String,
    pub bytes: u64,
    pub width: u64,
    pub height: u64,
    pub source: String,
}

/// The full structural validation every reader applies after a successful parse.
pub fn manifest_is_valid(manifest: &Manifest) -> bool {
    if !matches!(
        (manifest.schema, manifest.presentation),
        (1, None) | (2, Some(Presentation::Sketch))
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
    manifest.media.iter().all(|media| {
        image_reference(&media.hash, &media.ext)
            && hashes.insert(media.hash.as_str())
            && matches!(media.source.as_str(), "imported" | "generated")
            && !media.mime.is_empty()
            && media.bytes <= 128 * 1024 * 1024
            && (1..=16384).contains(&media.width)
            && (1..=16384).contains(&media.height)
    })
}

pub fn project_id(value: &str) -> bool {
    value.len() <= 128
        && value.strip_prefix("cp_").is_some_and(|tail| {
            !tail.is_empty()
                && tail.bytes().all(|byte| {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-'
                })
        })
}

pub fn image_reference(hash: &str, ext: &str) -> bool {
    hash.len() == 40
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "gif")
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
