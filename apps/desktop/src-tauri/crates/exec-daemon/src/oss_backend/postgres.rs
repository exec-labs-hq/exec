//! Private Unix-socket-only PostgreSQL bootstrap, major-version migration, and process spawn.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::process::{Child, Command as TokioCommand};

use super::pg_conf::{
    create_dir_0700, is_private_backup_file, load_or_mint_pgpass, reap_verified_stale_postmaster,
    write_bounded_postgresql_conf, write_private_secret,
};
use super::pg_wire::{ensure_exec_database, reset_restore_candidate};

const READY_TIMEOUT: Duration = Duration::from_secs(15);
const RESTORE_TIMEOUT: Duration = Duration::from_secs(30);
const RESTORE_PENDING: &str = "restore.pending";

pub(super) struct PreparedPostgres {
    pub pgdata: PathBuf,
    pub password: String,
    pub replay_backup: Option<PathBuf>,
}

pub(super) fn prepare_pgdata(
    oss_runtime: &Path,
    data_root: &Path,
    socket_dir: &Path,
) -> io::Result<PreparedPostgres> {
    let pg_root = data_root.join("postgres");
    create_dir_0700(&pg_root)?;
    let password = load_or_mint_pgpass(&pg_root.join("pgpass.secret"))?;
    let pgdata = pg_root.join("data");

    let postgres_bin = oss_runtime.join("postgres/bin/postgres");
    reap_verified_stale_postmaster(&pgdata, &postgres_bin)?;

    let backup_sql = data_root.join("backups/oss-postgres.sql");
    let has_backup = is_private_backup_file(&backup_sql)?;
    let pg_version_file = pgdata.join("PG_VERSION");
    let bundled_major = read_bundled_major_version(&postgres_bin)?;
    let pending_path = pg_root.join(RESTORE_PENDING);
    let pending = read_pending_restore(&pending_path, &bundled_major)?;
    if pending && !has_backup {
        return Err(io::Error::other("postgres restore backup is missing"));
    }
    let mut replay_pending = pending;
    if pg_version_file.is_file() {
        let existing_major = fs::read_to_string(&pg_version_file)?.trim().to_owned();
        if existing_major != bundled_major {
            if !has_backup {
                return Err(io::Error::other(
                    "postgres major version mismatch without logical backup",
                ));
            }
            let mut archive = pg_root.join(format!("data.pre-pg{existing_major}"));
            if archive.exists() {
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                archive = pg_root.join(format!("data.pre-pg{existing_major}-{ts}"));
            }
            mark_pending_restore(&pending_path, &bundled_major)?;
            fs::rename(&pgdata, &archive)?;
            run_initdb(oss_runtime, &pg_root, &pgdata, &password)?;
            replay_pending = true;
        }
    } else {
        if has_backup {
            mark_pending_restore(&pending_path, &bundled_major)?;
            replay_pending = true;
        }
        run_initdb(oss_runtime, &pg_root, &pgdata, &password)?;
    }

    write_bounded_postgresql_conf(&pgdata, socket_dir)?;
    Ok(PreparedPostgres {
        pgdata,
        password,
        replay_backup: replay_pending.then_some(backup_sql),
    })
}

pub(super) async fn spawn_and_wait_postgres(
    oss_runtime: &Path,
    data_root: &Path,
    socket_dir: &Path,
) -> io::Result<(Child, String)> {
    let oss_rt = oss_runtime.to_path_buf();
    let root = data_root.to_path_buf();
    let sock = socket_dir.to_path_buf();
    let prepared =
        tokio::task::spawn_blocking(move || prepare_pgdata(&oss_rt, &root, &sock)).await??;

    let postgres_bin = oss_runtime.join("postgres/bin/postgres");
    let bin_dir = oss_runtime.join("postgres/bin");
    let mut cmd = TokioCommand::new(&postgres_bin);
    cmd.env_clear()
        .env("PATH", format!("{}:/usr/bin:/bin", bin_dir.display()))
        .env("LC_ALL", "C")
        .env("LANG", "C")
        .env("TZ", "UTC")
        .arg("-D")
        .arg(&prepared.pgdata)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(home) = std::env::var_os("HOME") {
        cmd.env("HOME", home);
    }
    let mut child = cmd.spawn()?;

    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!(
                "postgres exited during startup: {status}"
            )));
        }
        let sock_probe = socket_dir.to_path_buf();
        let pw_probe = prepared.password.clone();
        if tokio::task::spawn_blocking(move || ensure_exec_database(&sock_probe, &pw_probe))
            .await?
            .is_ok()
        {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.start_kill();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "postgres readiness timed out",
            ));
        }
        tokio::time::sleep(Duration::from_millis(75)).await;
    }

    if let Some(sql_path) = prepared.replay_backup {
        let sock = socket_dir.to_path_buf();
        let pw = prepared.password.clone();
        let restored = async {
            tokio::task::spawn_blocking(move || reset_restore_candidate(&sock, &pw)).await??;
            replay_sql_dump(oss_runtime, socket_dir, &prepared.password, &sql_path).await?;
            fs::remove_file(data_root.join("postgres").join(RESTORE_PENDING))
        }
        .await;
        if let Err(err) = restored {
            tracing::warn!(target: "oss-backend", kind = ?err.kind(), "private postgres restore remains pending");
            super::terminate_child(&mut child, libc::SIGINT, super::PG_STOP_GRACE).await;
            return Err(err);
        }
        tracing::info!(target: "oss-backend", "replayed logical postgres backup");
    }

    Ok((child, prepared.password))
}

fn read_pending_restore(path: &Path, major: &str) -> io::Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    if !meta.is_file() || meta.len() > 16 || fs::read_to_string(path)?.trim() != major {
        return Err(io::Error::other(
            "postgres restore requires the target major version",
        ));
    }
    Ok(true)
}

fn mark_pending_restore(path: &Path, major: &str) -> io::Result<()> {
    write_private_secret(path, major)?;
    if let Some(dir) = path.parent() {
        fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

async fn replay_sql_dump(
    oss_runtime: &Path,
    socket_dir: &Path,
    password: &str,
    sql_path: &Path,
) -> io::Result<()> {
    let mut child = TokioCommand::new(oss_runtime.join("postgres/bin/psql"))
        .env_clear()
        .env("PGPASSWORD", password)
        .env("LC_ALL", "C")
        .args(["-X", "-q", "--single-transaction", "-v", "ON_ERROR_STOP=1"])
        .arg("--host")
        .arg(socket_dir)
        .args(["--port=5432", "--username=exec", "--dbname=exec", "--file"])
        .arg(sql_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    match tokio::time::timeout(RESTORE_TIMEOUT, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(_)) => Err(io::Error::other("postgres backup replay failed")),
        Ok(Err(err)) => Err(err),
        Err(_) => Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "postgres backup replay timed out",
        )),
    }
}

fn run_initdb(oss_runtime: &Path, pg_root: &Path, pgdata: &Path, password: &str) -> io::Result<()> {
    struct PathGuard(PathBuf, bool);
    impl Drop for PathGuard {
        fn drop(&mut self) {
            let _ = if self.1 {
                fs::remove_dir_all(&self.0)
            } else {
                fs::remove_file(&self.0)
            };
        }
    }
    let pid = std::process::id();
    let pwfile = pg_root.join(format!(".pwfile-{pid}.tmp"));
    let _pw_guard = PathGuard(pwfile.clone(), false);
    write_private_secret(&pwfile, password)?;
    let staging = pg_root.join(format!(".data-init-{pid}.tmp"));
    if fs::symlink_metadata(&staging).is_ok() {
        fs::remove_dir_all(&staging)?;
    }
    let _stage_guard = PathGuard(staging.clone(), true);

    let initdb_bin = oss_runtime.join("postgres/bin/initdb");
    let bin_dir = oss_runtime.join("postgres/bin");
    let status = Command::new(&initdb_bin)
        .env_clear()
        .env("PATH", format!("{}:/usr/bin:/bin", bin_dir.display()))
        .env("LC_ALL", "C")
        .env("TZ", "UTC")
        .args([
            &format!("--pgdata={}", staging.display()),
            "--username=exec",
            "--encoding=UTF8",
            "--locale-provider=libc",
            "--locale=C",
            "--auth-local=scram-sha-256",
            "--auth-host=reject",
            &format!("--pwfile={}", pwfile.display()),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if !status.success() {
        return Err(io::Error::other("initdb failed"));
    }
    create_dir_0700(&staging)?;
    if fs::symlink_metadata(pgdata).is_ok() && !pgdata.join("PG_VERSION").is_file() {
        fs::remove_dir_all(pgdata)?;
    }
    fs::rename(&staging, pgdata)
}

fn read_bundled_major_version(postgres_bin: &Path) -> io::Result<String> {
    let out = Command::new(postgres_bin)
        .env_clear()
        .arg("--version")
        .stdin(Stdio::null())
        .output()?;
    if !out.status.success() {
        return Err(io::Error::other("postgres --version failed"));
    }
    parse_postgres_major(&String::from_utf8_lossy(&out.stdout))
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "unrecognized postgres version"))
}

pub(crate) fn parse_postgres_major(version_output: &str) -> Option<String> {
    for token in version_output.split_whitespace().rev() {
        let digits: String = token.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Some(digits);
        }
    }
    None
}
