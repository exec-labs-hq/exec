//! Copy-on-write cloning of workspace state into a child worktree.
//!
//! On APFS `clonefile(2)` clones a whole tree in metadata, so a child shares the
//! parent's disk blocks until one of them writes. Anywhere else, or when the
//! kernel declines, a bounded recursive copy does the same job.
//!
//! A symlink is never followed. The kernel clones one as a link. The copying
//! path keeps a link only when it points inside the tree it came from, and
//! bounds the depth it walks, which the kernel path has no need to do.
//!
//! Cloning never overwrites: a file already in the destination (a tracked file
//! git checked out, whose edits were applied separately) is left as it is, so a
//! clone is safe to repeat.

use std::fs;
use std::io;
use std::path::{Component, Path};

/// The deepest directory nesting a clone walks. Deeper than any real project,
/// so a symlink loop or a hostile tree cannot make a clone run away.
const MAX_DEPTH: usize = 32;

fn refuse(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.to_string())
}

/// Clone the file or directory `src` to `dst`, creating parents as needed.
///
/// `src` itself must not be a symlink.
pub fn cow_clone_tree(src: &Path, dst: &Path) -> io::Result<()> {
    clone_root(src, dst, true)
}

/// Like [`cow_clone_tree`] but always copying, for filesystems without cloning
/// and for exercising the copying path anywhere.
pub fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    clone_root(src, dst, false)
}

fn clone_root(src: &Path, dst: &Path, kernel: bool) -> io::Result<()> {
    if fs::symlink_metadata(src)?.file_type().is_symlink() {
        return Err(refuse("a symlink is never cloned as a tree root"));
    }
    clone_entry(src, dst, 0, 0, kernel)
}

/// Clone every entry of the directory `src` into `dst` except those named in `skip`.
pub fn cow_clone_children_except(src: &Path, dst: &Path, skip: &[&str]) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        if skip.iter().any(|name| entry.file_name() == *name) {
            continue;
        }
        clone_entry(&entry.path(), &dst.join(entry.file_name()), 1, 0, true)?;
    }
    Ok(())
}

/// `link_depth` is how many directories below the clone root `src` sits, which
/// decides whether a relative symlink still points inside the tree.
fn clone_entry(
    src: &Path,
    dst: &Path,
    link_depth: usize,
    depth: usize,
    kernel: bool,
) -> io::Result<()> {
    if depth > MAX_DEPTH {
        return Err(refuse("the tree is nested too deeply to clone"));
    }
    let kind = fs::symlink_metadata(src)?.file_type();
    if kind.is_symlink() {
        return clone_symlink(src, dst, link_depth);
    }
    if kind.is_file() {
        return clone_file(src, dst, kernel);
    }
    if !kind.is_dir() {
        return Ok(());
    }
    if kernel && !dst.exists() && platform::clone_dir(src, dst)? {
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        clone_entry(
            &entry.path(),
            &dst.join(entry.file_name()),
            link_depth + 1,
            depth + 1,
            kernel,
        )?;
    }
    Ok(())
}

fn clone_file(src: &Path, dst: &Path, kernel: bool) -> io::Result<()> {
    if dst.symlink_metadata().is_ok() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if !(kernel && platform::clone_file(src, dst)?) {
        fs::copy(src, dst)?;
    }
    Ok(())
}

#[cfg(unix)]
fn clone_symlink(src: &Path, dst: &Path, link_depth: usize) -> io::Result<()> {
    let target = fs::read_link(src)?;
    if !stays_inside(&target, link_depth) || dst.symlink_metadata().is_ok() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    std::os::unix::fs::symlink(target, dst)
}

#[cfg(not(unix))]
fn clone_symlink(_src: &Path, _dst: &Path, _link_depth: usize) -> io::Result<()> {
    Ok(())
}

/// Whether a relative `target`, read from a link whose directory is `depth`
/// levels from the clone root (the root counts as 1), never climbs out of it.
fn stays_inside(target: &Path, depth: usize) -> bool {
    let mut level = depth as i64;
    for component in target.components() {
        match component {
            Component::Normal(_) => level += 1,
            Component::CurDir => {}
            Component::ParentDir => {
                level -= 1;
                if level < 1 {
                    return false;
                }
            }
            Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    true
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::CString;
    use std::io;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// `CLONE_NOFOLLOW` from `<sys/clonefile.h>`: clone a symlink itself, never its target.
    const CLONE_NOFOLLOW: u32 = 0x0001;

    /// `clonefile(2)` of one path. `Ok(false)` means the kernel cannot clone
    /// here (another filesystem, or the destination exists) and the caller copies.
    fn clone(src: &Path, dst: &Path) -> io::Result<bool> {
        let (src, dst) = (
            CString::new(src.as_os_str().as_bytes())?,
            CString::new(dst.as_os_str().as_bytes())?,
        );
        // SAFETY: both pointers are valid NUL-terminated strings for the call.
        let status = unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), CLONE_NOFOLLOW) };
        if status == 0 {
            return Ok(true);
        }
        match io::Error::last_os_error().raw_os_error() {
            Some(libc::ENOTSUP | libc::EXDEV | libc::EEXIST | libc::ENOENT) => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub fn clone_dir(src: &Path, dst: &Path) -> io::Result<bool> {
        match dst.parent() {
            Some(parent) => std::fs::create_dir_all(parent)?,
            None => return Ok(false),
        }
        clone(src, dst)
    }

    pub fn clone_file(src: &Path, dst: &Path) -> io::Result<bool> {
        clone(src, dst)
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use std::io;
    use std::path::Path;

    pub fn clone_dir(_src: &Path, _dst: &Path) -> io::Result<bool> {
        Ok(false)
    }

    pub fn clone_file(_src: &Path, _dst: &Path) -> io::Result<bool> {
        Ok(false)
    }
}

/// Whether `path` is a plain relative path with no way out: no `..`, root, or prefix.
pub fn is_contained(path: &Path) -> bool {
    path.components().all(|c| matches!(c, Component::Normal(_)))
}
