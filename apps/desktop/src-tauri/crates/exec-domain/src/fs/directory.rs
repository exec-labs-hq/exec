use std::path::{Path, PathBuf};

use crate::fs::{FileEntry, FileEntryKind};

pub fn ensure_registered_path(path: &Path, roots: &[String]) -> Result<PathBuf, String> {
    let canonical_path = path
        .canonicalize()
        .map_err(|_| "workspace path is unavailable".to_string())?;
    // Canonicalizing both sides prevents `worktree/link -> /private` from
    // escaping the allowlist. A normal lexical `starts_with` check would not.
    let allowed = roots.iter().any(|root| {
        Path::new(root)
            .canonicalize()
            .is_ok_and(|canonical_root| canonical_path.starts_with(canonical_root))
    });
    if allowed {
        Ok(canonical_path)
    } else {
        Err("path is outside the registered workspace".into())
    }
}

pub fn read_registered_directory(path: &Path, roots: &[String]) -> Result<Vec<FileEntry>, String> {
    let canonical_path = ensure_registered_path(path, roots)?;
    if !canonical_path.is_dir() {
        return Err("path is not a folder".into());
    }

    let mut entries = Vec::new();
    for result in std::fs::read_dir(&canonical_path).map_err(|error| error.to_string())? {
        let entry = result.map_err(|error| error.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // `.git` is implementation state rather than repository content and can
        // contain large object trees. Other dotfiles remain visible.
        if name == ".git" {
            continue;
        }
        let entry_path = entry.path();
        let resolved = entry_path
            .canonicalize()
            .map_err(|error| error.to_string())?;
        if !resolved.starts_with(&canonical_path) {
            continue;
        }
        let metadata = resolved.metadata().map_err(|error| error.to_string())?;
        let kind = if metadata.is_dir() {
            FileEntryKind::Folder
        } else if metadata.is_file() {
            FileEntryKind::File
        } else {
            continue;
        };
        entries.push(FileEntry {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            kind,
        });
    }
    entries.sort_by(|left, right| {
        kind_rank(left.kind)
            .cmp(&kind_rank(right.kind))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

fn kind_rank(kind: FileEntryKind) -> u8 {
    match kind {
        FileEntryKind::Folder => 0,
        FileEntryKind::File => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn reads_one_level_folders_first_and_hides_git_metadata() {
        let root = temp_dir("read");
        std::fs::create_dir(root.join("z-folder")).unwrap();
        std::fs::write(root.join("a.txt"), "a").unwrap();
        std::fs::create_dir(root.join(".git")).unwrap();

        let entries =
            read_registered_directory(&root, &[root.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "z-folder");
        assert_eq!(entries[0].kind, FileEntryKind::Folder);
        assert_eq!(entries[1].name, "a.txt");

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_paths_outside_registered_roots() {
        let root = temp_dir("root");
        let outside = temp_dir("outside");
        let error = read_registered_directory(&outside, &[root.to_string_lossy().into_owned()])
            .unwrap_err();
        assert_eq!(error, "path is outside the registered workspace");
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(outside).unwrap();
    }
}
