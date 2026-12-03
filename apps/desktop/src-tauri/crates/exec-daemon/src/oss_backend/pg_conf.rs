//! PostgreSQL configuration file writer, `pgpass.secret` management, and verified PID cleanup.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, Instant};

const MANAGED_BEGIN: &str = "# BEGIN EXEC OSS MANAGED";
const MANAGED_END: &str = "# END EXEC OSS MANAGED";

pub(crate) fn reap_verified_stale_postmaster(pgdata: &Path, executable: &Path) -> io::Result<()> {
    let pid_file = pgdata.join("postmaster.pid");
    let Ok(meta) = fs::symlink_metadata(&pid_file) else {
        return Ok(());
    };
    if !meta.file_type().is_file() || meta.len() > 4096 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "untrusted postmaster.pid",
        ));
    }
    let content = fs::read_to_string(&pid_file)?;
    let mut lines = content.lines();
    let pid = lines
        .next()
        .and_then(|l| l.trim().parse::<i32>().ok())
        .unwrap_or(0);
    if let Some(running) = (pid > 1)
        .then(|| process_executable(pid))
        .flatten()
        .filter(|p| executable_path_is_postgres(p))
    {
        let recorded_data = lines
            .next()
            .map(Path::new)
            .and_then(|p| p.canonicalize().ok());
        let recorded_start = lines.next().and_then(|line| line.parse::<u64>().ok());
        if Some(running) != executable.canonicalize().ok()
            || recorded_data.as_deref() != Some(pgdata.canonicalize()?.as_path())
            || !recorded_start.is_some_and(|started| matches_process_start(pid, started, pgdata))
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "postgres lock belongs to an unverified process",
            ));
        }
        tracing::warn!(target: "oss-backend", pid, "stopping stale private postgres process");
        unsafe {
            libc::kill(pid, libc::SIGINT);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while pid_file.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        if pid_file.exists() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "stale private postgres did not stop",
            ));
        }
    } else {
        tracing::info!(target: "oss-backend", pid, "stale postmaster.pid is not postgres; skipping signal");
        let _ = fs::remove_file(&pid_file);
    }
    Ok(())
}

pub(crate) fn executable_path_is_postgres(path: &Path) -> bool {
    path.as_os_str().as_encoded_bytes().ends_with(b"/postgres")
}

#[cfg(test)]
pub(crate) fn pid_is_postgres_executable(pid: i32) -> bool {
    process_executable(pid).is_some_and(|path| executable_path_is_postgres(&path))
}

#[cfg(target_os = "macos")]
fn process_executable(pid: i32) -> Option<std::path::PathBuf> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    let mut buf = [0u8; 4096];
    let len = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (len > 0).then(|| Path::new(OsStr::from_bytes(&buf[..len as usize])).to_path_buf())
}

#[cfg(target_os = "linux")]
fn process_executable(pid: i32) -> Option<std::path::PathBuf> {
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process_executable(_: i32) -> Option<std::path::PathBuf> {
    None
}

#[cfg(target_os = "macos")]
fn matches_process_start(pid: i32, started: u64, _: &Path) -> bool {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return false;
    }
    let info = unsafe { info.assume_init() };
    info.pbi_uid == unsafe { libc::geteuid() } && started.abs_diff(info.pbi_start_tvsec) <= 10
}

#[cfg(target_os = "linux")]
fn matches_process_start(pid: i32, _: u64, pgdata: &Path) -> bool {
    fs::read_link(format!("/proc/{pid}/cwd"))
        .ok()
        .is_some_and(|cwd| pgdata.canonicalize().is_ok_and(|data| cwd == data))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn matches_process_start(_: i32, _: u64, _: &Path) -> bool {
    false
}

pub(super) fn write_bounded_postgresql_conf(pgdata: &Path, socket_dir: &Path) -> io::Result<()> {
    let conf_path = pgdata.join("postgresql.conf");
    let existing = fs::read_to_string(&conf_path).unwrap_or_default();
    let mut preserved = String::new();
    let mut skipping = false;
    for line in existing.lines() {
        if line.trim() == MANAGED_BEGIN {
            skipping = true;
            continue;
        }
        if line.trim() == MANAGED_END {
            skipping = false;
            continue;
        }
        if !skipping {
            preserved.push_str(line);
            preserved.push('\n');
        }
    }
    let escaped_sock = socket_dir.to_string_lossy().replace('\'', "''");
    let block = format!(
        "{MANAGED_BEGIN}\nlisten_addresses = ''\nunix_socket_directories = '{escaped_sock}'\n\
unix_socket_permissions = 0700\nport = 5432\nshared_buffers = 32MB\nmax_connections = 25\n\
max_wal_size = 128MB\nmin_wal_size = 32MB\nlogging_collector = on\nlog_directory = 'log'\n\
log_filename = 'postgresql-%a.log'\nlog_truncate_on_rotation = on\nlog_rotation_age = 1d\n\
log_rotation_size = 5MB\n{MANAGED_END}\n"
    );
    preserved.push_str(&block);
    write_private_secret(&conf_path, preserved.trim_end())
}

pub(super) fn load_or_mint_pgpass(path: &Path) -> io::Result<String> {
    if let Ok(existing) = crate::accounts::oss_token::read_validated_token(path) {
        return Ok(existing);
    }
    if fs::symlink_metadata(path).is_ok() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "untrusted pgpass.secret",
        ));
    }
    crate::accounts::oss_token::rotate_token_file(path)
}

pub(super) fn write_private_secret(path: &Path, content: &str) -> io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let staging = dir.join(format!(".pg-stage-{}.tmp", std::process::id()));
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut f = opts.open(&staging)?;
    f.write_all(content.as_bytes())?;
    f.write_all(b"\n")?;
    f.sync_all()?;
    fs::rename(&staging, path)
}

pub(super) fn is_private_backup_file(path: &Path) -> io::Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    if !meta.file_type().is_file() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "untrusted postgres backup file",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if meta.uid() != unsafe { libc::geteuid() } || (meta.permissions().mode() & 0o077 != 0) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "untrusted postgres backup file",
            ));
        }
    }
    Ok(true)
}

pub(super) fn create_dir_0700(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}
