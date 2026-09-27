//! Symlink-safe helpers for generic `.exec` workspace files.

use super::*;

pub fn ensure_ignore_rule(root: &Path, rule: &str) -> io::Result<bool> {
    let exec_root = resolve_exec_directory(
        root,
        &[".exec"],
        true,
        "the Exec directory is not a directory inside the worktree",
    )?;
    let path = exec_root.join(".gitignore");
    let existing = match read_bounded(&path, MAX_EXEC_GITIGNORE_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            file.write_all(format!("{rule}\n").as_bytes())?;
            file.sync_all()?;
            fsync_dir(&exec_root)?;
            return Ok(true);
        }
        Err(error) => return Err(error),
    };
    let text = std::str::from_utf8(&existing)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Exec ignore file is not text"))?;
    if text.lines().any(|line| line.trim() == rule) {
        return Ok(false);
    }
    let mut file = OpenOptions::new().append(true).open(&path)?;
    if !existing.is_empty() && !existing.ends_with(b"\n") {
        file.write_all(b"\n")?;
    }
    file.write_all(format!("{rule}\n").as_bytes())?;
    file.sync_all()?;
    fsync_dir(&exec_root)?;
    Ok(true)
}

pub fn resolve_exec_directory(
    root: &Path,
    segments: &[&str],
    create: bool,
    purpose: &'static str,
) -> io::Result<PathBuf> {
    let mut directory = fs::canonicalize(root)?;
    for segment in segments {
        let next = directory.join(segment);
        if create {
            match fs::create_dir(&next) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        let metadata = fs::symlink_metadata(&next)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, purpose));
        }
        directory = next;
    }
    if fs::canonicalize(&directory)? != directory {
        return Err(io::Error::new(io::ErrorKind::InvalidData, purpose));
    }
    Ok(directory)
}
