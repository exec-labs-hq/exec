use super::{
    content_hash,
    dir::{component, Dir},
    NoteError, RecoveryFiles, RecoverySpool, Result,
};
use std::os::fd::AsRawFd;
#[cfg(target_os = "macos")]
fn rename(dir: &Dir, from: &str, to: &str, exchange: bool) -> Result<()> {
    let from = component(from)?;
    let to = component(to)?;
    let flags = if exchange {
        libc::RENAME_SWAP
    } else {
        libc::RENAME_EXCL
    };
    if unsafe {
        libc::renameatx_np(
            dir.file.as_raw_fd(),
            from.as_ptr(),
            dir.file.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
#[cfg(target_os = "linux")]
fn rename(dir: &Dir, from: &str, to: &str, exchange: bool) -> Result<()> {
    let from = component(from)?;
    let to = component(to)?;
    let flags = if exchange {
        libc::RENAME_EXCHANGE
    } else {
        libc::RENAME_NOREPLACE
    };
    if unsafe {
        libc::renameat2(
            dir.file.as_raw_fd(),
            from.as_ptr(),
            dir.file.as_raw_fd(),
            to.as_ptr(),
            flags,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn rename(_: &Dir, _: &str, _: &str, _: bool) -> Result<()> {
    Err(NoteError::Unsupported)
}
fn limit(name: &str) -> usize {
    if name == "MEMORY.md" {
        4 * 1024 * 1024
    } else {
        super::format::MAX_NOTE_BYTES
    }
}
pub(crate) fn publish(
    dir: &Dir,
    name: &str,
    bytes: &[u8],
    expected: Option<&str>,
    spool: &RecoverySpool,
    operation: &str,
) -> Result<RecoveryFiles> {
    // Exchange captures the file selected by the namespace operation. An editor
    // retaining an old descriptor can still write after capture; this is not a
    // portable atomic compare-and-swap against non-cooperating text editors.
    publish_with_hook(dir, name, bytes, expected, spool, operation, || {})
}
pub(crate) fn publish_with_hook<F: FnOnce()>(
    dir: &Dir,
    name: &str,
    bytes: &[u8],
    expected: Option<&str>,
    spool: &RecoverySpool,
    operation: &str,
    hook: F,
) -> Result<RecoveryFiles> {
    dir.revalidate()?;
    let preimage = if let Some(digest) = expected {
        let current = dir.read(name, limit(name))?;
        if content_hash(&current) != digest {
            return Err(super::conflict("stale_content"));
        }
        Some(current)
    } else {
        if dir.regular_exists(name)? {
            return Err(super::conflict("destination_exists"));
        }
        None
    };
    let mut files = spool.prepare(operation, bytes, preimage.as_deref())?;
    let temporary = format!(".exec-memory-{}.tmp", uuid::Uuid::new_v4());
    let mode = if dir.private {
        0o600
    } else if expected.is_some() {
        dir.mode(name)?
    } else {
        0o644
    };
    dir.create(&temporary, bytes, mode)?;
    spool.record_capture(&files, dir, &temporary, name)?;
    hook();
    if let Err(error) = rename(dir, &temporary, name, expected.is_some()) {
        // No destructive fallback on unsupported filesystems or unexpected destinations.
        let _ = dir.unlink(&temporary);
        return Err(error);
    }
    dir.sync()?;
    if let Some(digest) = expected {
        dir.protect(&temporary)?;
        let displaced = match dir.read(&temporary, limit(name)) {
            Ok(bytes) => bytes,
            Err(_) => {
                spool.mark_conflict(&files)?;
                return Err(NoteError::Conflict {
                    reason: "unreadable_displaced_file",
                    recovery_paths: vec![files.intended_path.clone(), dir.path.join(&temporary)],
                });
            }
        };
        spool.capture(&mut files, &displaced)?;
        if content_hash(&displaced) != digest {
            spool.mark_conflict(&files)?;
            return Err(NoteError::Conflict {
                reason: "late_editor_conflict",
                recovery_paths: vec![
                    files.intended_path.clone(),
                    files.displaced_path.clone().unwrap(),
                    dir.path.join(&temporary),
                ],
            });
        }
        dir.unlink(&temporary)?;
    }
    if dir.revalidate().is_err() {
        spool.mark_conflict(&files)?;
        return Err(super::conflict("changed_root_after_publication"));
    }
    if content_hash(&dir.read(name, limit(name))?) != content_hash(bytes) {
        spool.mark_conflict(&files)?;
        return Err(NoteError::Conflict {
            reason: "post_publish_edit",
            recovery_paths: vec![files.intended_path.clone(), dir.path.join(name)],
        });
    }
    Ok(files)
}
pub(crate) fn remove(
    dir: &Dir,
    name: &str,
    expected: &str,
    spool: &RecoverySpool,
    operation: &str,
) -> Result<RecoveryFiles> {
    remove_with_hook(dir, name, expected, spool, operation, || {})
}
pub(crate) fn remove_with_hook<F: FnOnce()>(
    dir: &Dir,
    name: &str,
    expected: &str,
    spool: &RecoverySpool,
    operation: &str,
    hook: F,
) -> Result<RecoveryFiles> {
    dir.revalidate()?;
    let preimage = dir.read(name, super::format::MAX_NOTE_BYTES)?;
    if content_hash(&preimage) != expected {
        return Err(super::conflict("stale_content"));
    }
    let mut files = spool.prepare(operation, b"", Some(&preimage))?;
    let captured = format!(".exec-memory-{}.tmp", uuid::Uuid::new_v4());
    spool.record_capture(&files, dir, &captured, name)?;
    hook();
    rename(dir, name, &captured, false)?;
    dir.sync()?;
    dir.protect(&captured)?;
    let displaced = dir.read(&captured, super::format::MAX_NOTE_BYTES)?;
    spool.capture(&mut files, &displaced)?;
    if content_hash(&displaced) != expected {
        // Restore only if the source name is still absent; never overwrite another edit.
        let _ = rename(dir, &captured, name, false);
        dir.sync()?;
        spool.mark_conflict(&files)?;
        return Err(NoteError::Conflict {
            reason: "late_move_edit",
            recovery_paths: vec![files.displaced_path.clone().unwrap(), dir.path.join(name)],
        });
    }
    dir.unlink(&captured)?;
    Ok(files)
}
