//! Idempotent live-file cleanup for file/directory transitions, including crash recovery.
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use crate::artifacts::files::durability::sync_directory;
use crate::artifacts::files::{
    directory, invalid, remove_checked_file, unavailable, validate_rel_path, MAX_FILES,
};

/// A destination directory may contain only tracked files being removed by this change.
pub(super) fn validate_layout(
    root: &Path,
    previous: &[String],
    next: &[String],
) -> Result<(), ServiceError> {
    let paths: Vec<_> = next
        .iter()
        .map(|name| validate_rel_path(name))
        .collect::<Result<_, _>>()?;
    for (index, path) in paths.iter().enumerate() {
        if paths[index + 1..]
            .iter()
            .any(|other| path.starts_with(other) || other.starts_with(path))
        {
            return Err(invalid("An artifact file cannot also be a folder."));
        }
    }
    let obsolete = obsolete_paths(root, previous, next)?;
    for name in next {
        let rel = validate_rel_path(name)?;
        let target = root.join(&rel);
        let mut current = root.to_path_buf();
        for component in rel.components() {
            current.push(component);
            let metadata = match std::fs::symlink_metadata(&current) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == ErrorKind::NotFound => break,
                Err(_) => return Err(unavailable()),
            };
            if metadata.file_type().is_symlink() {
                return Err(invalid("Artifact paths cannot contain symbolic links."));
            }
            if current == target {
                if metadata.is_dir() {
                    check_obsolete_directory(&current, &obsolete, &mut (MAX_FILES * 4))?;
                } else if !metadata.is_file() {
                    return Err(unavailable());
                }
            } else if metadata.is_file() {
                if !obsolete.contains(&current) {
                    return Err(invalid("A file already occupies an artifact folder path."));
                }
                break;
            } else if !metadata.is_dir() {
                return Err(unavailable());
            }
        }
    }
    Ok(())
}

fn check_obsolete_directory(
    root: &Path,
    obsolete: &[PathBuf],
    budget: &mut usize,
) -> Result<(), ServiceError> {
    for entry in std::fs::read_dir(root).map_err(|_| unavailable())? {
        if *budget == 0 {
            return Err(invalid("Artifact folder contains too many entries."));
        }
        *budget -= 1;
        let entry = entry.map_err(|_| unavailable())?;
        let path = entry.path();
        let kind = entry.file_type().map_err(|_| unavailable())?;
        if kind.is_file() && obsolete.contains(&path) {
            continue;
        }
        if kind.is_dir() && obsolete.iter().any(|old| old.starts_with(&path)) {
            check_obsolete_directory(&path, obsolete, budget)?;
        } else {
            return Err(invalid(
                "An untracked file or folder occupies an artifact file path.",
            ));
        }
    }
    Ok(())
}

fn obsolete_paths(
    root: &Path,
    previous: &[String],
    next: &[String],
) -> Result<Vec<PathBuf>, ServiceError> {
    previous
        .iter()
        .filter(|name| !next.contains(name))
        .map(|name| validate_rel_path(name).map(|rel| root.join(rel)))
        .collect()
}

pub(super) fn remove_obsolete_files(
    root: &Path,
    previous: &[String],
    next: &[String],
) -> Result<(), ServiceError> {
    directory(root, false)?;
    for path in obsolete_paths(root, previous, next)? {
        remove_stale_file(root, &path)?;
        let mut parent = path.parent();
        while let Some(folder) = parent.filter(|folder| *folder != root) {
            match std::fs::remove_dir(folder) {
                Ok(()) => sync_directory(folder.parent().ok_or_else(unavailable)?),
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error)
                    if matches!(
                        error.kind(),
                        ErrorKind::DirectoryNotEmpty | ErrorKind::NotADirectory
                    ) =>
                {
                    break
                }
                Err(_) => return Err(unavailable()),
            }
            parent = folder.parent();
        }
    }
    // Empty destination directories can predate the artifact or a prior interrupted apply.
    for name in next {
        let path = root.join(validate_rel_path(name)?);
        if path
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir())
        {
            std::fs::remove_dir(&path).map_err(|_| unavailable())?;
            sync_directory(path.parent().ok_or_else(unavailable)?);
        }
    }
    Ok(())
}

fn remove_stale_file(root: &Path, path: &Path) -> Result<(), ServiceError> {
    let mut current = root.to_path_buf();
    for component in path
        .strip_prefix(root)
        .map_err(|_| unavailable())?
        .components()
    {
        current.push(component);
        let metadata = match current.symlink_metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(unavailable()),
        };
        if metadata.file_type().is_symlink() {
            return Err(unavailable());
        }
        if metadata.is_file() {
            // A stale descendant no longer exists once a previous apply replaced its parent.
            if current == path {
                remove_checked_file(root, path.strip_prefix(root).map_err(|_| unavailable())?)?;
            }
            return Ok(());
        }
        if !metadata.is_dir() {
            return Err(unavailable());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::files::write_checked_file;
    use crate::artifacts::test_support::grant;

    #[test]
    fn next_set_ancestor_conflicts_fail_even_when_paths_do_not_exist() {
        let (root, _) = grant("conflicting-next-paths");
        let next = vec!["assets".to_owned(), "assets/app.js".to_owned()];
        assert!(validate_layout(&root, &[], &next).is_err());
        std::fs::write(root.join("assets"), "tracked").unwrap();
        assert!(validate_layout(&root, &["assets".to_owned()], &next).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interrupted_deletion_empty_ancestors_do_not_block_replacement_file() {
        let (root, _) = grant("interrupted-delete");
        std::fs::create_dir_all(root.join("assets/nested")).unwrap();
        let previous = vec!["assets/nested/app.js".to_owned()];
        let next = vec!["assets".to_owned()];
        validate_layout(&root, &previous, &next).unwrap();
        remove_obsolete_files(&root, &previous, &next).unwrap();
        write_checked_file(&root, Path::new("assets"), b"recovered").unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("assets")).unwrap(),
            "recovered"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
