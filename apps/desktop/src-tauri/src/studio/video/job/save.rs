//! Clean `<title>-<YYYYMMDD-HHMM>.mp4` naming, atomic `RENAME_EXCL` publication, and Finder reveal.
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use exec_domain::reliability::ServiceError;

use super::cancel::CancelToken;
use super::state::JobErrorCode;
use crate::studio::folder_names::{clean_export_stem, export_mp4_filename};

const MAX_COLLISION_ATTEMPTS: u32 = 999;

pub fn format_local_timestamp_now() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M").to_string()
}

pub fn compute_export_base_stem(
    project_title: &str,
    custom_name: Option<&str>,
    timestamp: &str,
) -> String {
    if let Some(raw) = custom_name.map(str::trim).filter(|s| !s.is_empty()) {
        return clean_export_stem(raw);
    }
    format!("{}-{timestamp}", clean_export_stem(project_title))
}

enum RenameOutcome {
    Published,
    NameTaken,
    CrossDevice,
    DiskFull,
    Failed,
}

#[cfg(target_os = "macos")]
fn try_rename_excl(src: &Path, dst: &Path) -> RenameOutcome {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let Ok(c_src) = CString::new(src.as_os_str().as_bytes()) else {
        return RenameOutcome::Failed;
    };
    let Ok(c_dst) = CString::new(dst.as_os_str().as_bytes()) else {
        return RenameOutcome::Failed;
    };
    let rc = unsafe { libc::renamex_np(c_src.as_ptr(), c_dst.as_ptr(), libc::RENAME_EXCL) };
    if rc == 0 {
        return RenameOutcome::Published;
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::EEXIST) => RenameOutcome::NameTaken,
        Some(libc::EXDEV) => RenameOutcome::CrossDevice,
        Some(libc::ENOSPC | libc::EDQUOT) => RenameOutcome::DiskFull,
        _ => RenameOutcome::Failed,
    }
}

#[cfg(not(target_os = "macos"))]
fn try_rename_excl(src: &Path, dst: &Path) -> RenameOutcome {
    if dst.symlink_metadata().is_ok() {
        return RenameOutcome::NameTaken;
    }
    match fs::rename(src, dst) {
        Ok(()) => RenameOutcome::Published,
        Err(_) => RenameOutcome::Failed,
    }
}

struct TempUnlinkGuard(Option<PathBuf>);
impl Drop for TempUnlinkGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn copy_and_publish_cross_device(
    src: &Path,
    out_dir: &Path,
    dst: &Path,
    cancel: &CancelToken,
) -> RenameOutcome {
    let temp_path = out_dir.join(format!(".exec-saving-{}", uuid::Uuid::new_v4()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let Ok(mut out_file) = opts.open(&temp_path) else {
        return RenameOutcome::Failed;
    };
    let mut guard = TempUnlinkGuard(Some(temp_path.clone()));
    let Ok(mut in_file) = File::open(src) else {
        return RenameOutcome::Failed;
    };

    let mut buf = vec![0_u8; 256 * 1024];
    loop {
        if cancel.is_cancelled() {
            return RenameOutcome::Failed;
        }
        let n = match in_file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => return RenameOutcome::Failed,
        };
        if let Err(err) = out_file.write_all(&buf[..n]) {
            return match err.raw_os_error() {
                Some(libc::ENOSPC | libc::EDQUOT) => RenameOutcome::DiskFull,
                _ => RenameOutcome::Failed,
            };
        }
    }
    if out_file.sync_all().is_err() {
        return RenameOutcome::Failed;
    }
    drop(out_file);

    let outcome = try_rename_excl(&temp_path, dst);
    if matches!(outcome, RenameOutcome::Published) {
        guard.0 = None;
        let _ = fs::remove_file(src);
    }
    outcome
}

pub fn publish_export_output_atomic(
    part_mp4: &Path,
    out_dir: &Path,
    base_stem: &str,
    cancel: &CancelToken,
) -> Result<(PathBuf, String), (JobErrorCode, String)> {
    let meta = part_mp4.symlink_metadata().map_err(|_| {
        let c = JobErrorCode::ExportFailed;
        (c, c.user_message().to_owned())
    })?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() == 0 {
        let c = JobErrorCode::ExportFailed;
        return Err((c, c.user_message().to_owned()));
    }

    for suffix in 1..=MAX_COLLISION_ATTEMPTS {
        if cancel.is_cancelled() {
            let c = JobErrorCode::Cancelled;
            return Err((c, c.user_message().to_owned()));
        }
        let file_name = export_mp4_filename(base_stem, suffix);
        let dst = out_dir.join(&file_name);
        if dst.symlink_metadata().is_ok() {
            continue;
        }
        let outcome = match try_rename_excl(part_mp4, &dst) {
            RenameOutcome::CrossDevice => {
                copy_and_publish_cross_device(part_mp4, out_dir, &dst, cancel)
            }
            other => other,
        };
        match outcome {
            RenameOutcome::Published => {
                exec_domain::fs::sync_parent_directory(out_dir);
                return Ok((dst, file_name));
            }
            RenameOutcome::NameTaken => continue,
            RenameOutcome::DiskFull => {
                let c = JobErrorCode::DiskFull;
                return Err((c, c.user_message().to_owned()));
            }
            RenameOutcome::CrossDevice | RenameOutcome::Failed => {
                if cancel.is_cancelled() {
                    let c = JobErrorCode::Cancelled;
                    return Err((c, c.user_message().to_owned()));
                }
                let c = JobErrorCode::ExportFailed;
                return Err((c, c.user_message().to_owned()));
            }
        }
    }

    let c = JobErrorCode::ExportFailed;
    Err((c, c.user_message().to_owned()))
}

pub fn build_reveal_argv(path: &Path) -> Result<(&'static str, [OsString; 2]), ServiceError> {
    if !path.is_absolute() {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Export file path is invalid.",
            false,
        ));
    }
    let meta = path.symlink_metadata().map_err(|_| {
        ServiceError::new(
            "not_found",
            "The exported video file was moved or deleted.",
            false,
        )
    })?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(ServiceError::new(
            "not_found",
            "The exported video file was moved or deleted.",
            false,
        ));
    }
    Ok((
        "/usr/bin/open",
        [OsString::from("-R"), path.as_os_str().to_owned()],
    ))
}

pub async fn reveal_in_finder(path: &Path) -> Result<(), ServiceError> {
    let (bin, argv) = build_reveal_argv(path)?;
    let status = tokio::process::Command::new(bin)
        .args(&argv)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|_| ServiceError::new("unavailable", "Could not reveal file in Finder.", true))?;
    if status.success() {
        Ok(())
    } else {
        Err(ServiceError::new(
            "unavailable",
            "Could not reveal file in Finder.",
            true,
        ))
    }
}
