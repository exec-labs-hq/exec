//! Read-only browsing of every file inside one skill, bundled or on disk.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use super::catalog::skill_files;

const ENTRYPOINT: &str = "SKILL.md";
const MAX_FILES: usize = 300;
const MAX_DEPTH: usize = 6;
const MAX_READ_BYTES: u64 = 512 * 1024;
const SKIPPED_DIRECTORIES: [&str; 3] = ["node_modules", "__pycache__", "target"];

/// One file inside a skill, addressed relative to the skill directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SkillFileEntry {
    /// Forward-slash path relative to the skill directory.
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowseError {
    /// The skill or file does not exist, or the path escapes the skill.
    Unavailable,
    /// The file is binary or too large to display.
    NotDisplayable,
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\'])
}

fn skill_directory(roots: &[PathBuf], name: &str) -> Option<PathBuf> {
    if !valid_name(name) {
        return None;
    }
    roots.iter().find_map(|root| {
        [".agents", ".claude"].iter().find_map(|parent| {
            let directory = root.join(parent).join("skills").join(name);
            directory.join(ENTRYPOINT).is_file().then_some(directory)
        })
    })
}

/// Every file in the skill, with `SKILL.md` first and the rest in path order.
pub fn list_skill_files(roots: &[PathBuf], name: &str) -> Option<Vec<SkillFileEntry>> {
    let mut entries = if let Some(bundled) = skill_files(name) {
        bundled
            .iter()
            .map(|file| SkillFileEntry {
                path: file.path.to_string(),
                size: file.contents.len() as u64,
            })
            .collect()
    } else {
        let directory = skill_directory(roots, name)?;
        let mut found = Vec::new();
        walk(&directory, &directory, 0, &mut found);
        found
    };
    entries.sort_by(|a, b| {
        (a.path != ENTRYPOINT, a.path.to_lowercase())
            .cmp(&(b.path != ENTRYPOINT, b.path.to_lowercase()))
    });
    Some(entries)
}

fn walk(base: &Path, directory: &Path, depth: usize, found: &mut Vec<SkillFileEntry>) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(children) = fs::read_dir(directory) else {
        return;
    };
    for child in children.flatten() {
        if found.len() >= MAX_FILES {
            return;
        }
        let file_name = child.file_name().to_string_lossy().to_string();
        let Ok(kind) = child.file_type() else {
            continue;
        };
        // Symlinks are never followed, so a skill cannot expose files outside itself.
        if file_name.starts_with('.') || kind.is_symlink() {
            continue;
        }
        let path = child.path();
        if kind.is_dir() {
            if !SKIPPED_DIRECTORIES.contains(&file_name.as_str()) {
                walk(base, &path, depth + 1, found);
            }
        } else if let (Ok(relative), Ok(metadata)) = (path.strip_prefix(base), child.metadata()) {
            let relative = relative
                .components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            found.push(SkillFileEntry {
                path: relative,
                size: metadata.len(),
            });
        }
    }
}

/// The text of one file inside the skill. Paths that leave the skill are refused.
pub fn read_skill_file(roots: &[PathBuf], name: &str, path: &str) -> Result<String, BrowseError> {
    if let Some(bundled) = skill_files(name) {
        return bundled
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.contents.to_string())
            .ok_or(BrowseError::Unavailable);
    }
    let relative = Path::new(path);
    if path.is_empty()
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(BrowseError::Unavailable);
    }
    let directory = skill_directory(roots, name).ok_or(BrowseError::Unavailable)?;
    let base = directory
        .canonicalize()
        .map_err(|_| BrowseError::Unavailable)?;
    let target = base
        .join(relative)
        .canonicalize()
        .map_err(|_| BrowseError::Unavailable)?;
    if !target.starts_with(&base) || !target.is_file() {
        return Err(BrowseError::Unavailable);
    }
    let size = fs::metadata(&target)
        .map_err(|_| BrowseError::Unavailable)?
        .len();
    if size > MAX_READ_BYTES {
        return Err(BrowseError::NotDisplayable);
    }
    String::from_utf8(fs::read(&target).map_err(|_| BrowseError::Unavailable)?)
        .map_err(|_| BrowseError::NotDisplayable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_nested_files_and_refuses_escapes() {
        let root = std::env::temp_dir().join(format!("exec-browse-{}", std::process::id()));
        let skill = root.join(".agents/skills/demo");
        fs::create_dir_all(skill.join("scripts")).unwrap();
        fs::write(skill.join("SKILL.md"), "# Demo").unwrap();
        fs::write(skill.join("scripts/run.py"), "print(1)").unwrap();
        fs::write(root.join("secret.txt"), "no").unwrap();
        let roots = vec![root.clone()];

        let paths: Vec<_> = list_skill_files(&roots, "demo")
            .unwrap()
            .into_iter()
            .map(|e| e.path)
            .collect();
        assert_eq!(paths, ["SKILL.md", "scripts/run.py"]);
        assert_eq!(
            read_skill_file(&roots, "demo", "scripts/run.py").unwrap(),
            "print(1)"
        );
        assert_eq!(
            read_skill_file(&roots, "demo", "../../../secret.txt"),
            Err(BrowseError::Unavailable)
        );
        assert_eq!(
            read_skill_file(&roots, "../demo", "SKILL.md"),
            Err(BrowseError::Unavailable)
        );
        fs::remove_dir_all(root).unwrap();
    }
}
