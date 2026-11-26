//! Checked file I/O primitives for streaming media installation (no whole-file buffers).
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};

use crate::studio::{
    checked_file::{DirectoryChain, Identity},
    file_io,
    host::errors,
    media_registry::MAX_PATH_BYTES,
};

pub(crate) const STREAM_CHUNK_BYTES: usize = 1024 * 1024;

pub(super) struct PartGuard {
    pub(super) path: PathBuf,
    pub(super) identity: Identity,
    pub(super) published: bool,
}

impl Drop for PartGuard {
    fn drop(&mut self) {
        if self.published {
            return;
        }
        if self
            .path
            .symlink_metadata()
            .ok()
            .and_then(|meta| Identity::of(&meta).ok())
            == Some(self.identity)
        {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub(super) fn open_checked_source(
    source_path: &Path,
    cap_bytes: u64,
) -> Result<File, ServiceError> {
    if !source_path.is_absolute()
        || source_path
            .to_str()
            .is_none_or(|s| s.len() > MAX_PATH_BYTES)
    {
        return Err(errors::invalid());
    }
    let meta = source_path
        .symlink_metadata()
        .map_err(|_| errors::invalid())?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 {
        return Err(errors::invalid());
    }
    if meta.len() > cap_bytes {
        return Err(errors::too_large());
    }
    let expected = Identity::of(&meta)?;
    let parent = source_path
        .parent()
        .ok_or_else(errors::invalid)?
        .canonicalize()
        .map_err(|_| errors::invalid())?;
    let name = source_path.file_name().ok_or_else(errors::invalid)?;
    let canonical = parent.join(name);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options.open(&canonical).map_err(|_| errors::invalid())?;
    let opened = file.metadata().map_err(|_| errors::invalid())?;
    if !opened.is_file() || Identity::of(&opened)? != expected {
        return Err(errors::invalid());
    }
    if opened.len() > cap_bytes {
        return Err(errors::too_large());
    }
    Ok(file)
}

pub(super) fn create_exclusive_part(media_root: &Path) -> Result<(File, PartGuard), ServiceError> {
    let part_name = format!(".studio-stream-{}.part", uuid::Uuid::new_v4());
    let path = file_io::relative(media_root, Path::new(&part_name))?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options.open(&path).map_err(|_| errors::invalid())?;
    let opened = file.metadata().map_err(|_| errors::invalid())?;
    file_io::verify_handle(&file, &path, &opened)?;
    let identity = Identity::of(&opened)?;
    Ok((
        file,
        PartGuard {
            path,
            identity,
            published: false,
        },
    ))
}

pub(super) fn read_chunk(source: &mut File, buf: &mut [u8]) -> Result<usize, ServiceError> {
    let mut filled = 0;
    while filled < buf.len() {
        match source.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(errors::invalid()),
        }
    }
    Ok(filled)
}

pub(super) fn ensure_media_dir(project: &Path, segments: &[&str]) -> Result<PathBuf, ServiceError> {
    let mut parents = DirectoryChain::capture(project)?;
    let mut current = project.to_owned();
    for segment in segments {
        parents.verify()?;
        current.push(segment);
        match std::fs::create_dir(&current) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(errors::invalid()),
        }
        parents.verify()?;
        file_io::directory(&current, false)?;
        parents = DirectoryChain::capture(&current)?;
    }
    Ok(current)
}

pub(super) fn verify_existing_stream(
    root: &Path,
    name: &Path,
    expected_bytes: u64,
    expected_hash: &str,
) -> Result<(), ServiceError> {
    let limit = usize::try_from(expected_bytes).unwrap_or(usize::MAX);
    let (mut file, _path, meta) = file_io::open_read(root, name, limit)?;
    if meta.len() != expected_bytes {
        return Err(errors::invalid());
    }
    let mut hasher = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
    let mut buf = vec![0_u8; STREAM_CHUNK_BYTES];
    let mut total: u64 = 0;
    loop {
        let count = read_chunk(&mut file, &mut buf)?;
        if count == 0 {
            break;
        }
        hasher.update(&buf[..count]);
        total += count as u64;
    }
    if total != expected_bytes {
        return Err(errors::invalid());
    }
    let actual: String = hasher
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if actual != expected_hash {
        return Err(errors::invalid());
    }
    Ok(())
}
