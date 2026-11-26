//! Secure helper temp directory (RAII cleanup) and 0600 request/result file I/O.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use super::{validate_job_id, video_tmp_root};

pub const MAX_RESULT_FILE_BYTES: usize = 4 * 1024 * 1024;

pub struct JobDirGuard {
    path: PathBuf,
}

impl JobDirGuard {
    pub fn create(app_data_dir: &Path, job_id: &str) -> io::Result<Self> {
        if !validate_job_id(job_id) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid video job id",
            ));
        }
        let root = video_tmp_root(app_data_dir);
        ensure_private_dir(&root)?;
        let job_dir = root.join(job_id);
        create_new_private_dir(&job_dir)?;
        let guard = Self { path: job_dir };
        create_new_private_dir(&guard.home_dir())?;
        Ok(guard)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn home_dir(&self) -> PathBuf {
        self.path.join("home")
    }

    pub fn request_path(&self) -> PathBuf {
        self.path.join("request.json")
    }

    pub fn result_path(&self) -> PathBuf {
        self.path.join("result.json")
    }
}

impl Drop for JobDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn ensure_private_dir(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "video temp root is not a real directory",
                ));
            }
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(path)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
            }
            Ok(())
        }
        Err(err) => Err(err),
    }
}

fn create_new_private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn write_request_file(path: &Path, payload: &serde_json::Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut file = options.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(&bytes)?;
    file.flush()
}

pub fn read_result_file(path: &Path) -> io::Result<serde_json::Value> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file: File = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "result path is not a regular file",
        ));
    }
    let mut bytes = Vec::with_capacity((meta.len() as usize).min(64 * 1024));
    file.take(MAX_RESULT_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_RESULT_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "result file exceeds size cap",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))
}
