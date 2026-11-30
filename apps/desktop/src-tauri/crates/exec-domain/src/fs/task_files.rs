//! A bounded, read-only listing of the ordinary result files in ONE managed Task folder.
//!
//! Every directory is opened as a descriptor and every component is no-follow, so a link is never
//! entered and the listing cannot leave the folder. Nothing is read, only names, sizes and times.
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use super::library::directory::Directory;

pub const TASK_FILES_MAX: usize = 500;
const MAX_ENTRIES: usize = 5_000;
const MAX_DEPTH: usize = 4;
/// Folders the Artifact and Canvas stores or the toolchain own.
const EXCLUDED_DIRS: &[&str] = &["artifacts", "canvases", "node_modules", "target"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskFile {
    pub relative: String,
    pub size: u64,
    pub modified_at: u64,
}

#[derive(Debug, Default)]
pub struct TaskFiles {
    /// Sorted by relative path.
    pub files: Vec<TaskFile>,
    /// A bound was reached, so more files may exist than were listed.
    pub truncated: bool,
}

/// Hidden names (`.exec`, `.git`, `.env`, save temporaries), keys and credential files.
fn is_internal_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.')
        || name.chars().any(char::is_control)
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".p12")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
        || lower.starts_with("credentials")
}

pub fn list_task_files(root: &Path, budget: Duration) -> TaskFiles {
    let mut scan = Scan {
        root,
        started: Instant::now(),
        budget,
        remaining: MAX_ENTRIES,
        out: TaskFiles::default(),
    };
    if let Ok(directory) = Directory::open(root) {
        scan.walk(directory, Path::new(""), 0);
    } else {
        scan.out.truncated = true;
    }
    scan.out.files.sort_by(|a, b| a.relative.cmp(&b.relative));
    scan.out
}

struct Scan<'a> {
    root: &'a Path,
    started: Instant,
    budget: Duration,
    remaining: usize,
    out: TaskFiles,
}

impl Scan<'_> {
    fn exhausted(&mut self) -> bool {
        let done = self.remaining == 0
            || self.out.files.len() >= TASK_FILES_MAX
            || self.started.elapsed() >= self.budget;
        self.out.truncated |= done;
        done
    }

    fn walk(&mut self, directory: Directory, relative: &Path, depth: usize) {
        let Ok(entries) = directory.entries() else {
            self.out.truncated = true;
            return;
        };
        let mut names = Vec::new();
        for entry in entries {
            if self.exhausted() {
                break;
            }
            self.remaining -= 1;
            if let Ok(name) = entry {
                names.push(name);
            }
        }
        names.sort();
        for name in names {
            if self.exhausted() {
                return;
            }
            let Some(text) = name.to_str().map(ToString::to_string) else {
                continue;
            };
            if is_internal_name(&text) {
                continue;
            }
            if depth == 0 && matches!(text.as_str(), "AGENTS.md" | "CLAUDE.md") {
                continue;
            }
            let path: PathBuf = relative.join(&name);
            if !directory.regular_or_directory(&name).unwrap_or(false) {
                continue;
            }
            let Ok(handle) = directory.child(&name) else {
                continue;
            };
            let Ok(metadata) = handle.metadata() else {
                continue;
            };
            if metadata.is_dir() {
                // The top-level Editor store has its own resource cards.
                if EXCLUDED_DIRS.contains(&&*text) || (depth == 0 && text == "editor") {
                    continue;
                }
                if depth >= MAX_DEPTH {
                    self.out.truncated = true;
                } else {
                    let child = Directory::from_child(handle, self.root.join(&path));
                    self.walk(child, &path, depth + 1);
                }
            } else if metadata.is_file() {
                let Some(label) = path.to_str() else { continue };
                self.out.files.push(TaskFile {
                    relative: label.replace('\\', "/"),
                    size: metadata.len(),
                    modified_at: metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .map_or(0, |time| time.as_millis().min(u128::from(u64::MAX)) as u64),
                });
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn lists_result_files_and_skips_internals_links_and_store_folders() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let base = root.path();
        std::fs::create_dir_all(base.join("out/deep")).unwrap();
        std::fs::create_dir_all(base.join(".exec/x")).unwrap();
        std::fs::create_dir_all(base.join("artifacts/a")).unwrap();
        std::fs::create_dir_all(base.join("canvases/c")).unwrap();
        std::fs::create_dir_all(base.join("editor/video")).unwrap();
        std::fs::create_dir_all(base.join("out/editor")).unwrap();
        for file in [
            "report.md",
            "out/data.csv",
            "out/deep/run.py",
            "slides.pdf",
            "AGENTS.md",
            "CLAUDE.md",
            ".env",
            "server.pem",
            "credentials.json",
            ".exec/x/state.json",
            "artifacts/a/index.html",
            "canvases/c/canvas.json",
            "editor/video/canvas.json",
            "out/editor/notes.md",
        ] {
            std::fs::write(base.join(file), "x").unwrap();
        }
        std::fs::write(outside.path().join("s.txt"), "s").unwrap();
        std::os::unix::fs::symlink(outside.path().join("s.txt"), base.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(outside.path(), base.join("linked")).unwrap();
        let listed = list_task_files(base, Duration::from_secs(3));
        let names: Vec<_> = listed.files.iter().map(|f| f.relative.as_str()).collect();
        assert_eq!(
            names,
            [
                "out/data.csv",
                "out/deep/run.py",
                "out/editor/notes.md",
                "report.md",
                "slides.pdf",
            ]
        );
        assert!(!listed.truncated);
    }

    #[test]
    fn bounds_are_reported_as_truncation_and_never_silent() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..(TASK_FILES_MAX + 5) {
            std::fs::write(root.path().join(format!("f{index:04}.txt")), "x").unwrap();
        }
        let listed = list_task_files(root.path(), Duration::from_secs(3));
        assert_eq!(listed.files.len(), TASK_FILES_MAX);
        assert!(listed.truncated);
        let mut deep = root.path().to_path_buf();
        for level in 0..7 {
            deep.push(format!("d{level}"));
        }
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("hidden.txt"), "x").unwrap();
        assert!(list_task_files(root.path(), Duration::from_secs(3)).truncated);
    }
}
