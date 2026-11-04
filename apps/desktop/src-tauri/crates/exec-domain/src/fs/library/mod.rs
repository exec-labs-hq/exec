//! One bounded, read-only catalog for a Store-authorized checkout.
pub(super) mod directory;
mod generations;
pub use generations::{list_library_generations, LibraryGeneration, LibraryGenerations};
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;

use crate::reliability::ServiceError;
use crate::store::Store;

const MAX_FILES: usize = 500;
const MAX_ENTRIES: usize = 30_000;
const MAX_DEPTH: usize = 4;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const SCAN_TIME: Duration = Duration::from_secs(3);

const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".cache",
    "vendor",
    ".venv",
    "__pycache__",
];
const IMPORTANT_STEMS: &[&str] = &[
    "readme",
    "agents",
    "claude",
    "gemini",
    "contributing",
    "architecture",
    "changelog",
    "license",
    "security",
    "makefile",
    "dockerfile",
];
const IMPORTANT_ROOT: &[&str] = &[
    "package.json",
    "cargo.toml",
    "pyproject.toml",
    "go.mod",
    "tsconfig.json",
    "docker-compose.yml",
    "docker-compose.yaml",
    "tauri.conf.json",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFile {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub updated_at: u64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFiles {
    pub files: Vec<LibraryFile>,
    pub truncated: bool,
    pub unavailable: bool,
}

pub fn library_root(
    store: &Store,
    user: &str,
    repository_id: &str,
    thread_id: Option<&str>,
) -> Result<PathBuf, ServiceError> {
    let repository = store
        .repository(user, repository_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(unavailable)?;
    let root = match thread_id {
        None => repository.path,
        Some(id) => {
            let thread = store
                .active_repository_thread(user, id)
                .map_err(|_| ServiceError::internal())?
                .filter(|thread| thread.repository_id.as_deref() == Some(repository_id))
                .ok_or_else(unavailable)?;
            thread.worktree_path
        }
    };
    let root = Path::new(&root).canonicalize().map_err(|_| unavailable())?;
    root.is_dir().then_some(root).ok_or_else(unavailable)
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "workspace_unavailable",
        "This workspace folder is unavailable.",
        true,
    )
}

fn relative_label(path: &Path) -> String {
    #[cfg(windows)]
    {
        path.to_string_lossy().replace('\\', "/")
    }
    #[cfg(not(windows))]
    {
        path.to_string_lossy().into_owned()
    }
}

fn excluded(relative: &Path) -> bool {
    let name = relative.file_name().unwrap_or_default().to_string_lossy();
    if EXCLUDED_DIRS.contains(&name.as_ref()) || (name.starts_with('.') && name != ".exec") {
        return true;
    }
    [
        ".exec/design",
        ".exec/artifacts",
        ".exec/local",
        ".exec/runtime",
        ".exec/.cache",
        ".exec/.drafts",
    ]
    .iter()
    .any(|prefix| relative.starts_with(prefix))
}

fn is_library_file(relative: &Path) -> bool {
    if relative.starts_with(".exec") {
        return true;
    }
    let name = relative
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let ext = relative
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "md" | "mdx" | "exe") {
        return true;
    }
    let label = relative_label(relative);
    if matches!(name.as_str(), "artifact.json" | "canvas.json")
        && (label.starts_with("artifacts/") || label.starts_with("canvases/"))
    {
        return true;
    }
    let stem = name.split('.').next().unwrap_or_default();
    if IMPORTANT_STEMS.contains(&stem) {
        return true;
    }
    relative.parent().is_none_or(|p| p.as_os_str().is_empty())
        && IMPORTANT_ROOT.contains(&name.as_str())
}

pub fn list_library_files(root: &Path) -> Result<LibraryFiles, ServiceError> {
    scan(root, MAX_FILES, MAX_ENTRIES, MAX_RESPONSE_BYTES, SCAN_TIME)
}

fn scan(
    root: &Path,
    max_files: usize,
    max_entries: usize,
    max_bytes: usize,
    timeout: Duration,
) -> Result<LibraryFiles, ServiceError> {
    let directory = directory::Directory::open(root).map_err(|_| unavailable())?;
    let mut scanner = Scanner {
        root,
        max_files,
        remaining: max_entries,
        remaining_bytes: max_bytes,
        timeout,
        started: Instant::now(),
        page: LibraryFiles::default(),
    };
    scanner.walk(directory, Path::new(""), 0);
    scanner
        .page
        .files
        .sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(scanner.page)
}

struct Scanner<'a> {
    root: &'a Path,
    max_files: usize,
    remaining: usize,
    remaining_bytes: usize,
    timeout: Duration,
    started: Instant,
    page: LibraryFiles,
}

impl Scanner<'_> {
    fn full(&mut self) -> bool {
        let full = self.remaining == 0
            || self.page.files.len() >= self.max_files
            || self.started.elapsed() >= self.timeout;
        self.page.truncated |= full;
        full
    }

    fn walk(&mut self, directory: directory::Directory, relative: &Path, depth: usize) {
        let Ok(entries) = directory.entries() else {
            self.page.unavailable = true;
            return;
        };
        let mut children = Vec::new();
        for entry in entries {
            if self.full() {
                break;
            }
            self.remaining -= 1;
            match entry {
                Ok(entry) => children.push(entry),
                Err(_) => self.page.unavailable = true,
            }
        }
        children.sort();
        for name in children {
            if self.page.files.len() >= self.max_files || self.started.elapsed() >= self.timeout {
                self.page.truncated = true;
                return;
            }
            if name.to_str().is_none() {
                self.page.unavailable = true;
                continue;
            }
            let relative_path = relative.join(&name);
            if excluded(&relative_path) {
                continue;
            }
            let Ok(regular) = directory.regular_or_directory(&name) else {
                self.page.unavailable = true;
                continue;
            };
            if !regular {
                continue;
            }
            let Ok(handle) = directory.child(&name) else {
                self.page.unavailable = true;
                continue;
            };
            let Ok(metadata) = handle.metadata() else {
                self.page.unavailable = true;
                continue;
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                if depth >= MAX_DEPTH || self.remaining == 0 {
                    self.page.truncated = true;
                } else {
                    self.walk(
                        directory::Directory::from_child(handle, self.root.join(&relative_path)),
                        &relative_path,
                        depth + 1,
                    );
                }
            } else if metadata.is_file() && is_library_file(&relative_path) {
                let item = LibraryFile {
                    name: name.to_string_lossy().into_owned(),
                    path: self
                        .root
                        .join(&relative_path)
                        .to_string_lossy()
                        .into_owned(),
                    relative_path: relative_label(&relative_path),
                    updated_at: metadata
                        .modified()
                        .ok()
                        .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
                        .map(|date| date.as_millis().min(u64::MAX as u128) as u64)
                        .unwrap_or(0),
                };
                let item_bytes = serde_json::to_vec(&item)
                    .map(|bytes| bytes.len().saturating_add(1))
                    .unwrap_or(usize::MAX);
                if item_bytes > self.remaining_bytes {
                    self.page.truncated = true;
                    return;
                }
                self.remaining_bytes -= item_bytes;
                self.page.files.push(item);
            }
        }
    }
}
