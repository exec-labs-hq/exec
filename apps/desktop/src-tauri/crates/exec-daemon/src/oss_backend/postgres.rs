//! Private Unix-socket-only PostgreSQL bootstrap, major-version migration, and process spawn.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::process::{Child, Command as TokioCommand};

use super::pg_conf::{
    create_dir_0700, load_or_mint_pgpass, reap_verified_stale_postmaster,
    write_bounded_postgresql_conf, write_private_secret,
};
use super::pg_wire::{ensure_exec_database, replay_sql_dump};

const READY_TIMEOUT: Duration = Duration::from_secs(15);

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

    reap_verified_stale_postmaster(&pgdata)?;

    let backup_sql = data_root.join("backups/oss-postgres.sql");
    let has_backup = fs::symlink_metadata(&backup_sql).is_ok_and(|m| m.file_type().is_file());
    let pg_version_file = pgdata.join("PG_VERSION");
    let bundled_major = read_bundled_major_version(&oss_runtime.join("postgres/bin/postgres"))?;

    let mut replay_backup = None;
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
            fs::rename(&pgdata, &archive)?;
            run_initdb(oss_runtime, &pg_root, &pgdata, &password)?;
            replay_backup = Some(backup_sql);
        }
    } else {
        run_initdb(oss_runtime, &pg_root, &pgdata, &password)?;
        if has_backup {
            replay_backup = Some(backup_sql);
        }
    }

    write_bounded_postgresql_conf(&pgdata, socket_dir)?;
    Ok(PreparedPostgres {
        pgdata,
        password,
        replay_backup,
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
        let rt = oss_runtime.to_path_buf();
        let sock = socket_dir.to_path_buf();
        let pw = prepared.password.clone();
        if let Err(err) =
            tokio::task::spawn_blocking(move || replay_sql_dump(&rt, &sock, &pw, &sql_path)).await?
        {
            let _ = child.start_kill();
            return Err(err);
        }
        tracing::info!(target: "oss-backend", "replayed logical postgres backup");
    }

    Ok((child, prepared.password))
}

fn run_initdb(oss_runtime: &Path, pg_root: &Path, pgdata: &Path, password: &str) -> io::Result<()> {
    let pwfile = pg_root.join(format!(".pwfile-{}.tmp", std::process::id()));
    struct PwFileGuard(PathBuf);
    impl Drop for PwFileGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let _guard = PwFileGuard(pwfile.clone());
    write_private_secret(&pwfile, password)?;

    let initdb_bin = oss_runtime.join("postgres/bin/initdb");
    let bin_dir = oss_runtime.join("postgres/bin");
    let status = Command::new(&initdb_bin)
        .env_clear()
        .env("PATH", format!("{}:/usr/bin:/bin", bin_dir.display()))
        .env("LC_ALL", "C")
        .env("TZ", "UTC")
        .args([
            &format!("--pgdata={}", pgdata.display()),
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
    create_dir_0700(pgdata)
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
