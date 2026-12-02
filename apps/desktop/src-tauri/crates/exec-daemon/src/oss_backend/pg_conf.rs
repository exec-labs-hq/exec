//! PostgreSQL configuration file writer, `pgpass.secret` management, and verified PID cleanup.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, Instant};

const MANAGED_BEGIN: &str = "# BEGIN EXEC OSS MANAGED";
const MANAGED_END: &str = "# END EXEC OSS MANAGED";

pub(crate) fn reap_verified_stale_postmaster(pgdata: &Path) -> io::Result<()> {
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
    let pid = content
        .lines()
        .next()
        .and_then(|l| l.trim().parse::<i32>().ok())
        .unwrap_or(0);
    if pid > 1 && pid_is_postgres_executable(pid) {
        tracing::warn!(target: "oss-backend", pid, "stopping stale private postgres process");
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && unsafe { libc::kill(pid, 0) } == 0 {
            std::thread::sleep(Duration::from_millis(50));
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

#[cfg(target_os = "macos")]
pub(crate) fn pid_is_postgres_executable(pid: i32) -> bool {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    let mut buf = [0u8; 4096];
    let len = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    len > 0 && executable_path_is_postgres(Path::new(OsStr::from_bytes(&buf[..len as usize])))
}

#[cfg(target_os = "linux")]
pub(crate) fn pid_is_postgres_executable(pid: i32) -> bool {
    fs::read_link(format!("/proc/{pid}/exe")).is_ok_and(|p| executable_path_is_postgres(&p))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn pid_is_postgres_executable(_: i32) -> bool {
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
