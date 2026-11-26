//! Generated media is identified by the canvas manifest, never by guessing image filenames.
use std::collections::HashSet;
use std::ffi::OsStr;
use std::io::Read;
use std::path::Path;
use std::time::{Instant, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::manifests::canvas::media_reference;

use super::{
    directory::Directory, rules::relative_label, MAX_ENTRIES, MAX_FILES, MAX_RESPONSE_BYTES,
    SCAN_TIME,
};

const MAX_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;

#[cfg(test)]
#[path = "generation_tests.rs"]
mod tests;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGeneration {
    pub id: String,
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub updated_at: u64,
    pub draft: bool,
    pub canvas_id: String,
    /// What the person calls the canvas the file came from.
    pub canvas_title: Option<String>,
    pub duration_ms: Option<u64>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGenerations {
    pub generations: Vec<LibraryGeneration>,
    pub truncated: bool,
    pub unavailable: bool,
}

/// All traversal is descriptor-relative, including the private draft root's parent chain.
fn directory(path: &Path) -> std::io::Result<Directory> {
    let anchor = path
        .ancestors()
        .last()
        .ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut directory = Directory::open(anchor)?;
    let mut location = anchor.to_path_buf();
    for part in path.components() {
        match part {
            std::path::Component::RootDir | std::path::Component::Prefix(_) => continue,
            std::path::Component::Normal(name) => {
                let handle = directory.child(name)?;
                if !handle.metadata()?.is_dir() {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                location.push(name);
                directory = Directory::from_child(handle, location.clone());
            }
            _ => return Err(std::io::ErrorKind::InvalidInput.into()),
        }
    }
    Ok(directory)
}

fn text(directory: &Directory, name: &str) -> std::io::Result<Value> {
    let handle = directory.child(OsStr::new(name))?;
    let metadata = handle.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_MANIFEST_BYTES {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    let mut bytes = Vec::new();
    handle
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_MANIFEST_BYTES as usize {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    serde_json::from_slice(&bytes).map_err(|_| std::io::ErrorKind::InvalidData.into())
}

pub fn list_library_generations(root: &Path, thread_id: Option<&str>) -> LibraryGenerations {
    let mut scan = Scan {
        page: LibraryGenerations::default(),
        started: Instant::now(),
        remaining: MAX_ENTRIES,
        bytes: MAX_RESPONSE_BYTES,
    };
    scan.root(root, false, thread_id);
    if let Some(drafts) = crate::paths::drafts_path_for_worktree(root)
        .or_else(|| crate::paths::drafts_path_for_task_scope(root))
    {
        scan.root(&drafts, true, thread_id);
    }
    scan.page.generations.sort_by(|a, b| a.id.cmp(&b.id));
    scan.page
}

struct Scan {
    page: LibraryGenerations,
    started: Instant,
    remaining: usize,
    bytes: usize,
}

impl Scan {
    fn full(&mut self) -> bool {
        let full = self.remaining == 0
            || self.page.generations.len() >= MAX_FILES
            || self.started.elapsed() >= SCAN_TIME;
        self.page.truncated |= full;
        full
    }

    fn root(&mut self, base: &Path, draft: bool, thread_id: Option<&str>) {
        for surface in ["canvases", "editor"] {
            self.surface(base, surface, draft, thread_id);
        }
    }

    fn surface(&mut self, base: &Path, surface: &str, draft: bool, thread_id: Option<&str>) {
        if self.full() {
            return;
        }
        let content = base.join(surface);
        let canvases = match directory(&content) {
            Ok(directory) => directory,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => {
                self.page.unavailable = true;
                return;
            }
        };
        let Ok(entries) = canvases.entries() else {
            self.page.unavailable = true;
            return;
        };
        let mut names = Vec::new();
        for entry in entries {
            if self.full() {
                break;
            }
            self.remaining -= 1;
            match entry {
                Ok(name) => names.push(name),
                Err(_) => self.page.unavailable = true,
            }
        }
        names.sort();
        for name in names {
            if self.full() {
                break;
            }
            let Some(slug) = name.to_str().filter(|slug| !slug.starts_with('.')) else {
                continue;
            };
            if !canvases.regular_or_directory(&name).unwrap_or(false) {
                continue;
            }
            let Ok(handle) = canvases.child(&name) else {
                self.page.unavailable = true;
                continue;
            };
            if !handle.metadata().is_ok_and(|m| m.is_dir()) {
                continue;
            }
            let path = content.join(slug);
            let project = Directory::from_child(handle, path.clone());
            self.canvas(&project, &path, base, draft, thread_id);
        }
    }

    fn canvas(
        &mut self,
        project: &Directory,
        path: &Path,
        base: &Path,
        draft: bool,
        thread_id: Option<&str>,
    ) {
        let manifest = match text(project, "canvas.json") {
            Ok(value) => value,
            Err(_) => {
                self.page.unavailable = true;
                return;
            }
        };
        let Some(canvas_id) = manifest["id"]
            .as_str()
            .filter(|id| id.starts_with("cp_") && id.len() <= 128)
        else {
            self.page.unavailable = true;
            return;
        };
        let canvas_title = manifest["title"]
            .as_str()
            .filter(|title| !title.is_empty())
            .map(str::to_owned);
        let Some(media) = manifest["media"].as_array() else {
            self.page.unavailable = true;
            return;
        };
        let mut seen = HashSet::new();
        for item in media {
            if self.full() {
                break;
            }
            self.remaining -= 1;
            if item["source"] != "generated" {
                continue;
            }
            let Some(hash) = item["hash"].as_str().filter(|hash| {
                hash.len() == 40
                    && hash
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            }) else {
                self.page.unavailable = true;
                continue;
            };
            // The manifest's own rule for which extensions can name a media file.
            let Some(ext) = item["ext"]
                .as_str()
                .filter(|ext| media_reference(hash, ext).is_some())
            else {
                self.page.unavailable = true;
                continue;
            };
            if !seen.insert(hash) {
                continue;
            }
            let relative = Path::new("media")
                .join(&hash[..2])
                .join(format!("{hash}.{ext}"));
            // Anchor each media parent to the already-open project descriptor.
            let checked = (|| {
                let media = project.child(OsStr::new("media"))?;
                if !media.metadata()?.is_dir() {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                let media = Directory::from_child(media, path.join("media"));
                let prefix = media.child(OsStr::new(&hash[..2]))?;
                if !prefix.metadata()?.is_dir() {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                let prefix = Directory::from_child(prefix, path.join("media").join(&hash[..2]));
                let file = prefix.child(OsStr::new(&format!("{hash}.{ext}")))?;
                let metadata = file.metadata()?;
                if !metadata.is_file() {
                    return Err(std::io::ErrorKind::InvalidData.into());
                }
                Ok::<_, std::io::Error>(metadata)
            })();
            let metadata = match checked {
                Ok(metadata) => metadata,
                Err(_) => {
                    self.page.unavailable = true;
                    continue;
                }
            };
            let absolute = path.join(relative);
            let item = LibraryGeneration {
                id: format!(
                    "{}:{canvas_id}:{hash}",
                    if draft { "draft" } else { "saved" }
                ),
                name: format!("{hash}.{ext}"),
                relative_path: relative_label(absolute.strip_prefix(base).unwrap_or(&absolute)),
                path: absolute.to_string_lossy().into_owned(),
                updated_at: metadata
                    .modified()
                    .ok()
                    .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
                    .map(|date| date.as_millis().min(u64::MAX as u128) as u64)
                    .unwrap_or(0),
                draft,
                canvas_id: canvas_id.to_owned(),
                canvas_title: canvas_title.clone(),
                duration_ms: item["durationMs"].as_u64(),
                thread_id: thread_id.map(str::to_owned),
            };
            let size = serde_json::to_vec(&item).map_or(usize::MAX, |bytes| bytes.len() + 1);
            if size > self.bytes {
                self.page.truncated = true;
                return;
            }
            self.bytes -= size;
            self.page.generations.push(item);
        }
    }
}
