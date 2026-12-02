//! Atomic `0600` logical SQL dump (`oss-postgres.sql`) for scheduled backups and clean shutdown.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use exec_domain::store::backup::{BackupActivityProbe, BackupPreferences};
use tokio::process::Command as TokioCommand;
use tokio::sync::watch;
use tokio::time::Instant;

const BACKUP_FILE_NAME: &str = "oss-postgres.sql";
const MAX_SLEEP: Duration = Duration::from_secs(24 * 60 * 60);
const RETRY_INTERVAL: Duration = Duration::from_secs(15 * 60);
const SCHEDULED_DUMP_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) async fn write_logical_backup(
    oss_runtime: &Path,
    data_root: &Path,
    socket_dir: &Path,
    password: &str,
    timeout: Duration,
) -> io::Result<PathBuf> {
    let backups_dir = data_root.join("backups");
    create_backups_dir(&backups_dir)?;

    let mut nonce = [0u8; 6];
    let _ = getrandom::getrandom(&mut nonce);
    let hex: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
    let staging_path = backups_dir.join(format!(
        ".oss-postgres-{}-{hex}.sql.tmp",
        std::process::id()
    ));

    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let staged_file = opts.open(&staging_path)?;
    let stdout_file = staged_file.try_clone()?;

    let pg_dump_bin = oss_runtime.join("postgres/bin/pg_dump");
    let mut child = TokioCommand::new(&pg_dump_bin)
        .env_clear()
        .env("PGPASSWORD", password)
        .env("LC_ALL", "C")
        .env("TZ", "UTC")
        .args([
            "--no-owner",
            "--no-privileges",
            &format!("--host={}", socket_dir.display()),
            "--port=5432",
            "--username=exec",
            "exec",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;

    let wait_res = tokio::time::timeout(timeout, child.wait()).await;
    match wait_res {
        Ok(Ok(status)) if status.success() => {
            staged_file.sync_all()?;
            let final_path = backups_dir.join(BACKUP_FILE_NAME);
            fs::rename(&staging_path, &final_path)?;
            #[cfg(unix)]
            if let Ok(dir_fd) = fs::File::open(&backups_dir) {
                let _ = dir_fd.sync_all();
            }
            tracing::info!(target: "oss-backend", "wrote logical postgres backup");
            Ok(final_path)
        }
        Ok(Ok(_)) | Ok(Err(_)) | Err(_) => {
            let _ = child.start_kill();
            let _ = fs::remove_file(&staging_path);
            Err(io::Error::other("pg_dump logical backup failed"))
        }
    }
}

pub(super) async fn run_scheduled_oss_backup(
    oss_runtime: PathBuf,
    data_root: PathBuf,
    socket_dir: PathBuf,
    password: Arc<std::sync::RwLock<String>>,
    activity: Arc<dyn BackupActivityProbe>,
    mut preferences: watch::Receiver<BackupPreferences>,
    mut stop: watch::Receiver<bool>,
) {
    loop {
        let settings = tokio::select! {
            biased;
            _ = stop.wait_for(|&s| s) => return,
            res = preferences.wait_for(|s| s.enabled) => match res {
                Ok(s) => *s,
                Err(_) => return,
            },
        };
        let interval = settings.interval_days.duration();
        let target = data_root.join("backups").join(BACKUP_FILE_NAME);
        let due_in = fs::symlink_metadata(&target)
            .ok()
            .filter(|m| m.file_type().is_file())
            .and_then(|m| m.modified().ok())
            .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
            .filter(|age| *age < interval)
            .map(|age| interval - age);

        let delay = if let Some(remaining) = due_in {
            remaining
        } else if activity.backup_is_safe() {
            let pw = password.read().unwrap_or_else(|e| e.into_inner()).clone();
            match write_logical_backup(
                &oss_runtime,
                &data_root,
                &socket_dir,
                &pw,
                SCHEDULED_DUMP_TIMEOUT,
            )
            .await
            {
                Ok(_) => interval,
                Err(_) => {
                    tracing::warn!(target: "oss-backend", "scheduled logical postgres backup skipped");
                    RETRY_INTERVAL
                }
            }
        } else {
            RETRY_INTERVAL
        };

        tokio::select! {
            biased;
            _ = stop.wait_for(|&s| s) => return,
            _ = tokio::time::sleep_until(Instant::now() + delay.min(MAX_SLEEP)) => {}
            changed = preferences.changed() => {
                if changed.is_err() {
                    return;
                }
            }
        }
    }
}

fn create_backups_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
    }
}
