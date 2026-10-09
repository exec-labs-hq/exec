//! Bounded, exact-path cleanup after ownership, baseline validation and recovery.
use crate::notes::{dir::Dir, NoteError};
use std::{ffi::CString, os::fd::AsRawFd, path::Path};
const MARKER: &str = ".legacy-cleanup-complete";

pub fn cleanup(data_dir: &Path) -> Result<(), NoteError> {
    let dir = Dir::open(data_dir, false, true)?;
    if dir.regular_exists(MARKER)? {
        return Ok(());
    }
    let mut remaining = 10_000usize;
    for name in ["memory.db", "memory.db-wal", "memory.db-shm"] {
        remove(&dir, name, false, 0, &mut remaining)?;
    }
    remove(&dir, "backups", true, 0, &mut remaining)?;
    dir.create(MARKER, b"notes-and-exec-db-v1\n", 0o600)
}

fn remove(
    dir: &Dir,
    name: &str,
    directory_allowed: bool,
    depth: usize,
    remaining: &mut usize,
) -> Result<(), NoteError> {
    if depth > 8 || *remaining == 0 {
        return Err(NoteError::Limit);
    }
    *remaining -= 1;
    let name_c = CString::new(name).map_err(|_| NoteError::Invalid("cleanup path".into()))?;
    let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
    let rc = unsafe {
        libc::fstatat(
            dir.file.as_raw_fd(),
            name_c.as_ptr(),
            metadata.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if rc != 0 {
        let error = std::io::Error::last_os_error();
        if error.kind() == std::io::ErrorKind::NotFound {
            return Ok(());
        }
        return Err(error.into());
    }
    let metadata = unsafe { metadata.assume_init() };
    if metadata.st_uid != unsafe { libc::geteuid() } {
        return Err(NoteError::Invalid("cleanup owner mismatch".into()));
    }
    let kind = metadata.st_mode & libc::S_IFMT;
    if kind == libc::S_IFREG && metadata.st_nlink == 1 {
        return dir.unlink(name);
    }
    if kind != libc::S_IFDIR || !directory_allowed {
        return Err(NoteError::Invalid("unsafe legacy cleanup target".into()));
    }
    let child = dir.child(name, false, true)?;
    for entry in child.names()? {
        remove(&child, &entry, true, depth + 1, remaining)?;
    }
    child.revalidate()?;
    if unsafe { libc::unlinkat(dir.file.as_raw_fd(), name_c.as_ptr(), libc::AT_REMOVEDIR) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    dir.sync()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_retries_without_main_file_and_preserves_unrelated_paths() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("memory.db-wal"), "old").unwrap();
        std::fs::create_dir(tmp.path().join("backups")).unwrap();
        std::fs::write(tmp.path().join("backups/old.db"), "old").unwrap();
        std::fs::write(tmp.path().join("writer-runs"), "keep").unwrap();
        cleanup(tmp.path()).unwrap();
        assert!(!tmp.path().join("memory.db-wal").exists());
        assert!(!tmp.path().join("backups").exists());
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("writer-runs")).unwrap(),
            "keep"
        );
        cleanup(tmp.path()).unwrap();
    }
    #[test]
    fn cleanup_refuses_symlink_and_never_touches_target() {
        let tmp = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        std::fs::write(external.path().join("keep"), "data").unwrap();
        std::os::unix::fs::symlink(external.path(), tmp.path().join("backups")).unwrap();
        assert!(cleanup(tmp.path()).is_err());
        assert!(external.path().join("keep").exists());
        assert!(!tmp.path().join(MARKER).exists());
    }
}
