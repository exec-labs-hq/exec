//! Darwin `sun_path`-safe owner-only Unix socket directory for private PostgreSQL.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

const MAX_PG_SOCKET_PATH_BYTES: usize = 100;
const PG_SOCKET_FILENAME: &str = ".s.PGSQL.5432";

/// Resolves and prepares `<per_uid_temp>/exec-pg-<12hex_sha256_of_data_root>` with mode `0700`,
/// verifying non-symlink ownership (`geteuid()`) and `< 100`-byte PostgreSQL socket path length.
pub fn prepare_socket_dir(data_root: &Path) -> io::Result<PathBuf> {
    let dir_name = socket_dir_name(data_root);
    let base = select_base_temp_dir(&dir_name);
    prepare_socket_dir_under(&base, &dir_name)
}

pub(crate) fn socket_dir_name(data_root: &Path) -> String {
    let digest = Sha256::digest(data_root.as_os_str().as_encoded_bytes());
    let hex = format!("{digest:x}");
    format!("exec-pg-{}", &hex[..12])
}

pub(crate) fn prepare_socket_dir_under(base: &Path, dir_name: &str) -> io::Result<PathBuf> {
    let dir = base.join(dir_name);
    let probe = dir.join(PG_SOCKET_FILENAME);
    if probe.as_os_str().as_encoded_bytes().len() >= MAX_PG_SOCKET_PATH_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "postgres unix socket path exceeds sun_path limit",
        ));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err),
        }

        let dir_fd = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
            .open(&dir)?;
        let opened_meta = dir_fd.metadata()?;
        let euid = unsafe { libc::geteuid() };
        if !opened_meta.file_type().is_dir() || opened_meta.uid() != euid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "postgres socket directory is not owned by current user",
            ));
        }
        if opened_meta.permissions().mode() & 0o077 != 0 {
            use std::os::fd::AsRawFd;
            let rc = unsafe { libc::fchmod(dir_fd.as_raw_fd(), 0o700) };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let verified = fs::symlink_metadata(&dir)?;
        if !verified.file_type().is_dir()
            || verified.uid() != euid
            || (verified.permissions().mode() & 0o077 != 0)
            || verified.dev() != opened_meta.dev()
            || verified.ino() != opened_meta.ino()
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "postgres socket directory failed ownership or permission check",
            ));
        }
    }

    #[cfg(not(unix))]
    {
        fs::create_dir_all(&dir)?;
    }

    Ok(dir)
}

fn select_base_temp_dir(dir_name: &str) -> PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(darwin_tmp) = darwin_user_temp_dir() {
        let candidate = darwin_tmp.join(dir_name).join(PG_SOCKET_FILENAME);
        if candidate.as_os_str().as_encoded_bytes().len() < MAX_PG_SOCKET_PATH_BYTES {
            return darwin_tmp;
        }
    }
    PathBuf::from("/tmp")
}

#[cfg(target_os = "macos")]
fn darwin_user_temp_dir() -> Option<PathBuf> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let needed = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, std::ptr::null_mut(), 0) };
    if needed == 0 || needed > 4096 {
        return None;
    }
    let mut buf = vec![0u8; needed];
    let written = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_TEMP_DIR,
            buf.as_mut_ptr().cast::<libc::c_char>(),
            buf.len(),
        )
    };
    if written == 0 || written > buf.len() {
        return None;
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(written);
    let trimmed = buf[..end].strip_suffix(b"/").unwrap_or(&buf[..end]);
    if trimmed.is_empty() {
        return None;
    }
    Some(PathBuf::from(OsStr::from_bytes(trimmed)))
}
