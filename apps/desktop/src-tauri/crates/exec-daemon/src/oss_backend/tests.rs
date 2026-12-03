//! Deterministic unit and lifecycle tests for `oss_backend`.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::oss_endpoint::{read_validated_endpoint, OssApiEndpointRecord};
use exec_domain::store::backup::{BackupActivityProbe, BackupPreferences};
use tokio::sync::watch;

#[path = "test_runtime.rs"]
mod test_runtime;
use test_runtime::{build_fake_oss_runtime, spawn_fake_pg_wire};

use super::api::build_database_url;
use super::pg_conf::{
    executable_path_is_postgres, pid_is_postgres_executable, reap_verified_stale_postmaster,
};
use super::postgres::{parse_postgres_major, prepare_pgdata};
use super::socket_dir::prepare_socket_dir;
use super::start_with_runtime_dir;
use crate::accounts::oss_token::{read_validated_token, rotate_token_file};

struct AlwaysSafeProbe;
impl BackupActivityProbe for AlwaysSafeProbe {
    fn backup_is_safe(&self) -> bool {
        true
    }
}

#[test]
fn socket_dir_is_private_owned_and_within_sun_path_budget() {
    let data = tempfile::tempdir().unwrap();
    let long_nested = data
        .path()
        .join("very-long-application-support-segment-for-darwin-sun-path-check");
    let sock_dir = prepare_socket_dir(&long_nested).unwrap();
    let probe = sock_dir.join(".s.PGSQL.5432");
    assert!(probe.as_os_str().as_encoded_bytes().len() < 100);
    let meta = fs::symlink_metadata(&sock_dir).unwrap();
    assert!(meta.file_type().is_dir());
    assert_eq!(meta.permissions().mode() & 0o077, 0);

    let url = build_database_url(Path::new("/var/folders/ab/cd/T/exec-pg-123456"), "deadbeef");
    assert_eq!(
        url,
        "postgres://exec:deadbeef@/exec?host=%2Fvar%2Ffolders%2Fab%2Fcd%2FT%2Fexec-pg-123456&port=5432&sslmode=disable"
    );
}

#[test]
fn stale_postmaster_pid_never_signals_non_postgres_process() {
    assert!(executable_path_is_postgres(Path::new(
        "/opt/oss-runtime/postgres/bin/postgres"
    )));
    assert!(!executable_path_is_postgres(Path::new("/bin/launchd")));
    assert_eq!(
        parse_postgres_major("postgres (PostgreSQL) 17.4").as_deref(),
        Some("17")
    );

    let self_pid = std::process::id() as i32;
    assert!(!pid_is_postgres_executable(self_pid));

    let pgdata = tempfile::tempdir().unwrap();
    let pid_file = pgdata.path().join("postmaster.pid");
    fs::write(&pid_file, format!("{self_pid}\n/tmp/pgdata\n")).unwrap();
    reap_verified_stale_postmaster(
        pgdata.path(),
        Path::new("/opt/oss-runtime/postgres/bin/postgres"),
    )
    .unwrap();
    assert!(
        !pid_file.exists(),
        "unverified stale postmaster.pid is cleaned without signalling"
    );
}

fn wait_for_epoch(path: &Path, epoch: u64) -> OssApiEndpointRecord {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Ok((record, _)) = read_validated_endpoint(path) {
            if record.epoch == epoch {
                return record;
            }
        }
        assert!(
            Instant::now() < deadline,
            "API did not become ready at epoch {epoch}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn supervisor_rotates_token_recovers_api_crash_dumps_sql_and_upgrades_major_version() {
    let dir = tempfile::tempdir().unwrap();
    let runtime_dir = dir.path().join("oss-runtime");
    let data_root = dir.path().join("data");
    fs::create_dir_all(&data_root).unwrap();
    build_fake_oss_runtime(&runtime_dir, "16");

    let prior_token = rotate_token_file(&data_root.join("oss-local.token")).unwrap();
    let sock_dir = prepare_socket_dir(&data_root).unwrap();
    let stop_pg_wire = Arc::new(AtomicBool::new(false));
    spawn_fake_pg_wire(sock_dir, stop_pg_wire.clone());

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let (_pref_tx, pref_rx) = watch::channel(BackupPreferences::default());

    let mut handle = start_with_runtime_dir(
        &runtime_dir,
        &data_root,
        rt.handle().clone(),
        Arc::new(AlwaysSafeProbe),
        pref_rx.clone(),
    )
    .unwrap();

    let rotated = read_validated_token(&data_root.join("oss-local.token")).unwrap();
    assert_ne!(prior_token, rotated);

    let ep_path = data_root.join("oss-api.endpoint.json");
    let (ep1, _) = read_validated_endpoint(&ep_path).unwrap();
    assert_eq!(ep1.epoch, 1);

    assert_eq!(unsafe { libc::kill(ep1.pid as i32, libc::SIGKILL) }, 0);
    assert_ne!(wait_for_epoch(&ep_path, 2).pid, ep1.pid);

    // Once a crashed Postgres has been replaced, a failed API start must reuse it.
    let starts = data_root.join("postgres/data/fake-starts");
    let pg_pid: i32 = fs::read_to_string(&starts).unwrap().trim().parse().unwrap();
    fs::write(runtime_dir.join("fail-api-once"), "").unwrap();
    assert_eq!(unsafe { libc::kill(pg_pid, libc::SIGKILL) }, 0);
    wait_for_epoch(&ep_path, 4);
    assert_eq!(fs::read_to_string(starts).unwrap().lines().count(), 2);

    handle.shutdown();
    let backup_sql = data_root.join("backups/oss-postgres.sql");
    assert!(backup_sql.is_file(), "backup must run after the API drains");
    assert!(!ep_path.exists());
    assert_eq!(
        fs::symlink_metadata(&backup_sql)
            .unwrap()
            .permissions()
            .mode()
            & 0o077,
        0
    );

    build_fake_oss_runtime(&runtime_dir, "17");
    let mut handle2 = start_with_runtime_dir(
        &runtime_dir,
        &data_root,
        rt.handle().clone(),
        Arc::new(AlwaysSafeProbe),
        pref_rx,
    )
    .unwrap();
    assert!(data_root.join("postgres/data.pre-pg16").is_dir());
    assert_eq!(
        fs::read_to_string(data_root.join("postgres/data/PG_VERSION"))
            .unwrap()
            .trim(),
        "17"
    );
    assert!(runtime_dir.join("restored-by-psql").is_file());
    handle2.shutdown();
    stop_pg_wire.store(true, Ordering::Release);
    rt.shutdown_timeout(Duration::from_secs(2));
}

#[test]
fn interrupted_initdb_recovers_and_untrusted_backup_file_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let runtime_dir = dir.path().join("oss-runtime");
    let data_root = dir.path().join("data");
    fs::create_dir_all(&data_root).unwrap();
    build_fake_oss_runtime(&runtime_dir, "16");
    // Match real PostgreSQL initdb: refuse a non-empty target directory.
    let initdb = runtime_dir.join("postgres/bin/initdb");
    fs::write(
        &initdb,
        "#!/bin/sh\nfor arg in \"$@\"; do case \"$arg\" in --pgdata=*) pgdata=\"${arg#--pgdata=}\" ;; esac; done\nif [ -d \"$pgdata\" ] && [ -n \"$(ls -A \"$pgdata\")\" ]; then exit 1; fi\nmkdir -p \"$pgdata\" && chmod 0700 \"$pgdata\" && printf '16\\n' > \"$pgdata/PG_VERSION\" && : > \"$pgdata/postgresql.conf\"\n",
    )
    .unwrap();
    fs::set_permissions(&initdb, fs::Permissions::from_mode(0o755)).unwrap();

    // Simulate a crash mid-initdb leaving a non-empty data dir with no PG_VERSION.
    let partial = data_root.join("postgres/data/base");
    fs::create_dir_all(&partial).unwrap();
    fs::write(partial.join("partial"), b"incomplete").unwrap();
    let sock = prepare_socket_dir(&data_root).unwrap();
    prepare_pgdata(&runtime_dir, &data_root, &sock)
        .expect("interrupted partial initdb directory must recover cleanly");
    assert_eq!(
        fs::read_to_string(data_root.join("postgres/data/PG_VERSION"))
            .unwrap()
            .trim(),
        "16"
    );

    // A world-readable SQL backup must never be admitted for psql replay.
    let backup_dir = data_root.join("backups");
    fs::create_dir_all(&backup_dir).unwrap();
    let backup = backup_dir.join("oss-postgres.sql");
    fs::write(&backup, b"SELECT 1;\n").unwrap();
    fs::set_permissions(&backup, fs::Permissions::from_mode(0o644)).unwrap();
    let err = prepare_pgdata(&runtime_dir, &data_root, &sock)
        .err()
        .expect("group/world-readable backup must be rejected");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
}
