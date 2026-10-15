use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use serde_json::json;
use ttf_parser::{name_id, Face};

use super::replay::{self, Remembered};
use super::scan_source::scan_source;
use super::source_cache::{Source, SourceCache};
use super::{sfnt, FontFile, ScannedFonts};
use crate::studio::{checked_file::CheckedFile, file_io, host::errors};

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
use super::scan_phase_observation::{self as phase_work, Counter, Phase, Timer};

pub(super) const MAX_FILES: usize = 20_000;
const MAX_FAMILIES: usize = 10_000;
const MAX_DIRECTORIES: usize = 4_096;

pub(super) fn scan(cache: &Path) -> Result<ScannedFonts, ServiceError> {
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let collection_timer = Timer::begin(Phase::Collection);
    let mut paths = BTreeSet::new();
    let mut roots = vec![
        PathBuf::from("/System/Library/Fonts"),
        PathBuf::from("/Library/Fonts"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(PathBuf::from(home).join("Library/Fonts"));
    }
    let mut visited = 0;
    for root in roots {
        collect(&root, 0, &mut visited, &mut paths)?;
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    drop(collection_timer);
    scan_paths(cache, paths)
}

pub(super) fn scan_paths(
    cache: &Path,
    paths: BTreeSet<PathBuf>,
) -> Result<ScannedFonts, ServiceError> {
    if paths.len() > MAX_FILES {
        return Err(errors::busy());
    }
    let directory = file_io::directory(cache, true)?;
    let remembered = SourceCache::load(&directory);
    let verified = verify_remembered(&directory, &remembered, &paths);
    let mut build = Build::default();
    let mut next = SourceCache::default();
    for path in &paths {
        // Freshness is checked again here, after the faces were verified and before they are used.
        let source = match remembered.get(path).filter(|source| is_fresh(path, source)) {
            Some(source) if build.replay(source, &verified)? => Some(source.clone()),
            _ => scan_source(&directory, path, &mut build)?,
        };
        if let Some(source) = source {
            next.insert(path, source);
        }
    }
    if next != remembered {
        next.save(&directory);
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let _catalog_timer = Timer::begin(Phase::Catalog);
    Ok(build.finish(directory))
}

/// The faces of every unchanged source that are still intact in the normalized cache.
fn verify_remembered<'a>(
    directory: &Path,
    remembered: &'a SourceCache,
    paths: &BTreeSet<PathBuf>,
) -> BTreeSet<Remembered<'a>> {
    let faces: BTreeSet<_> = paths
        .iter()
        .filter_map(|path| remembered.get(path).filter(|source| is_fresh(path, source)))
        .flat_map(|source| &source.faces)
        .filter_map(|face| {
            Some((
                face.file.as_deref()?,
                face.family.as_str(),
                face.style.as_str(),
            ))
        })
        .collect();
    if faces.is_empty() {
        return BTreeSet::new();
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let verify_timer = Timer::begin(Phase::CacheVerify);
    let (verified, bytes) = replay::verify(directory, faces);
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    {
        drop(verify_timer);
        phase_work::record(Counter::VerifiedBytes, bytes);
    }
    #[cfg(not(all(target_os = "macos", any(test, feature = "isolated-release-qa"))))]
    let _ = bytes;
    verified
}

/// True only when the file is still admitted as an ordinary file and carries the remembered stamp.
fn is_fresh(path: &Path, source: &Source) -> bool {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return false;
    };
    CheckedFile::open(parent, Path::new(name), sfnt::MAX_SOURCE_BYTES, None)
        .is_ok_and(|file| file.stamp() == source.stamp)
}

/// Faces accepted so far, in deterministic source order.
#[derive(Default)]
pub(super) struct Build {
    families: BTreeMap<String, BTreeMap<String, String>>,
    files: Vec<FontFile>,
}

impl Build {
    pub(super) fn has(&self, family: &str, style: &str) -> bool {
        self.families
            .get(family)
            .is_some_and(|styles| styles.contains_key(style))
    }

    pub(super) fn ensure_room(&self, family: &str) -> Result<(), ServiceError> {
        if self.files.len() >= MAX_FILES
            || (!self.families.contains_key(family) && self.families.len() >= MAX_FAMILIES)
        {
            return Err(errors::busy());
        }
        Ok(())
    }

    pub(super) fn push(&mut self, family: String, style: String, file: String) {
        let id = uuid::Uuid::new_v4().to_string();
        self.families
            .entry(family.clone())
            .or_default()
            .insert(style.clone(), id.clone());
        self.files.push(FontFile {
            id,
            file,
            family,
            style,
        });
    }

    /// Accepts a source's remembered faces exactly as scanning it would, or returns false
    /// without changing anything when any face it needs is unverified or was never normalized.
    fn replay(
        &mut self,
        source: &Source,
        verified: &BTreeSet<Remembered<'_>>,
    ) -> Result<bool, ServiceError> {
        let mut accepted: Vec<(&str, &str, &str)> = Vec::new();
        for face in &source.faces {
            let (family, style) = (face.family.as_str(), face.style.as_str());
            if self.has(family, style)
                || accepted.iter().any(|(_, f, s)| (*f, *s) == (family, style))
            {
                continue;
            }
            match face.file.as_deref() {
                Some(file) if verified.contains(&(file, family, style)) => {
                    accepted.push((file, family, style));
                }
                _ => return Ok(false),
            }
        }
        for (file, family, style) in accepted {
            self.ensure_room(family)?;
            self.push(family.to_owned(), style.to_owned(), file.to_owned());
        }
        Ok(true)
    }

    fn finish(self, directory: PathBuf) -> ScannedFonts {
        let families = self.families.into_iter().map(|(family,styles)| {
            let default = styles.get("Regular").or_else(||styles.values().next()).cloned().unwrap_or_default();
            json!({"family":family,"fontId":default,"styles":styles.into_iter()
                .map(|(name,font_id)|json!({"name":name,"fontId":font_id,"faceIndex":0})).collect::<Vec<_>>()})
        }).collect::<Vec<_>>();
        ScannedFonts {
            directory,
            files: self.files,
            families: json!(families),
        }
    }
}

/// Family and style exactly as the scanner has always named a face.
pub(super) fn face_names(face: &Face<'_>) -> Option<(String, String)> {
    let family = name_value(face, name_id::TYPOGRAPHIC_FAMILY)
        .or_else(|| name_value(face, name_id::FAMILY))?;
    let style = name_value(face, name_id::TYPOGRAPHIC_SUBFAMILY)
        .or_else(|| name_value(face, name_id::SUBFAMILY))
        .unwrap_or_else(|| "Regular".to_owned());
    Some((family, style))
}

fn collect(
    root: &Path,
    depth: usize,
    visited: &mut usize,
    files: &mut BTreeSet<PathBuf>,
) -> Result<(), ServiceError> {
    if depth > 8 {
        return Ok(());
    }
    let Ok(metadata) = root.symlink_metadata() else {
        return Ok(());
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Ok(());
    }
    *visited += 1;
    if *visited > MAX_DIRECTORIES {
        return Err(errors::busy());
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return Ok(());
    };
    let mut paths = Vec::new();
    for entry in entries {
        if paths.len() >= MAX_FILES {
            return Err(errors::busy());
        }
        let Ok(entry) = entry else {
            continue;
        };
        paths.push(entry.path());
    }
    paths.sort();
    for path in paths {
        let Ok(metadata) = path.symlink_metadata() else {
            continue;
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            collect(&path, depth + 1, visited, files)?;
        } else if metadata.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    matches!(
                        ext.to_ascii_lowercase().as_str(),
                        "ttf" | "otf" | "ttc" | "otc"
                    )
                })
        {
            if files.len() >= MAX_FILES {
                return Err(errors::busy());
            }
            files.insert(path);
        }
    }
    Ok(())
}

fn name_value(face: &Face<'_>, name_id: u16) -> Option<String> {
    let mut names = face
        .names()
        .into_iter()
        .filter(|name| name.name_id == name_id)
        .filter_map(|name| name.to_string().map(|text| (name.language_id, text)));
    let first = names.next()?;
    let (_, text) = if first.0 == 0x409 {
        first
    } else {
        names
            .find(|(language, _)| *language == 0x409)
            .unwrap_or(first)
    };
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 256 || text.contains('\0') {
        return None;
    }
    Some(text.to_owned())
}

#[cfg(test)]
#[path = "scan_tests.rs"]
mod tests;

#[cfg(all(test, target_os = "macos"))]
#[path = "scan_cache_tests.rs"]
mod cache_tests;

#[cfg(all(test, target_os = "macos"))]
#[path = "profile_tests.rs"]
mod profile_tests;
