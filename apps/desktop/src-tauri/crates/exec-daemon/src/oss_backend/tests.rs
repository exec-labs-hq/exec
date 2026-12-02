//! Deterministic unit and lifecycle tests for `oss_backend`.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::oss_endpoint::read_validated_endpoint;
use exec_domain::store::backup::{BackupActivityProbe, BackupPreferences};
use tokio::sync::watch;

use super::api::build_database_url;
use super::pg_conf::{
    executable_path_is_postgres, pid_is_postgres_executable, reap_verified_stale_postmaster,
};
use super::postgres::parse_postgres_major;
use super::socket_dir::prepare_socket_dir;
use super::start_with_runtime_dir;
use crate::accounts::oss_token::{read_validated_token, rotate_token_file};

struct AlwaysSafeProbe;
impl BackupActivityProbe for AlwaysSafeProbe {
    fn backup_is_safe(&self) -> bool {
        true
    }
}

fn write_executable(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// Spawns a lightweight Unix-socket PG v3 mock that answers startup + simple queries (`CREATE DATABASE`, `SELECT 1`, replay).
fn spawn_fake_pg_wire(socket_dir: PathBuf, stop: Arc<AtomicBool>, replayed: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        fs::create_dir_all(&socket_dir).unwrap();
        let sock_path = socket_dir.join(".s.PGSQL.5432");
        let _ = fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path).unwrap();
        listener.set_nonblocking(true).unwrap();
        while !stop.load(Ordering::Acquire) {
            if let Ok((mut stream, _)) = listener.accept() {
                let replayed = replayed.clone();
                std::thread::spawn(move || {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut len_buf = [0u8; 4];
                    if stream.read_exact(&mut len_buf).is_err() {
                        return;
                    }
                    let startup_len = i32::from_be_bytes(len_buf) as usize;
                    let mut body = vec![0u8; startup_len.saturating_sub(4)];
                    let _ = stream.read_exact(&mut body);
                    // AuthOk ('R', len=8, code=0) + ReadyForQuery ('Z', len=5, 'I')
                    let _ =
                        stream.write_all(b"R\x00\x00\x00\x08\x00\x00\x00\x00Z\x00\x00\x00\x05I");
                    let _ = stream.flush();
                    loop {
                        let mut hdr = [0u8; 5];
                        if stream.read_exact(&mut hdr).is_err() {
                            break;
                        }
                        let qlen = (i32::from_be_bytes(hdr[1..5].try_into().unwrap()) as usize)
                            .saturating_sub(4);
                        let mut qbody = vec![0u8; qlen];
                        if stream.read_exact(&mut qbody).is_err() {
                            break;
                        }
                        if hdr[0] == b'Q' {
                            let sql = String::from_utf8_lossy(&qbody);
                            if sql.to_ascii_uppercase().contains("FROM STDIN;") {
                                let _ = stream.write_all(b"G\x00\x00\x00\x07\x00\x00\x00");
                            } else {
                                let _ =
                                    stream.write_all(b"C\x00\x00\x00\x07OK\x00Z\x00\x00\x00\x05I");
                            }
                            let _ = stream.flush();
                        } else if hdr[0] == b'c' {
                            replayed.store(true, Ordering::Release);
                            let _ = stream.write_all(b"C\x00\x00\x00\x07OK\x00Z\x00\x00\x00\x05I");
                            let _ = stream.flush();
                        }
                    }
                });
            } else {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let _ = fs::remove_file(&sock_path);
    });
}

fn build_fake_oss_runtime(runtime_dir: &Path, major_version: &str) {
    write_executable(
        &runtime_dir.join("postgres/bin/initdb"),
        &format!(
            "#!/bin/sh\nfor arg in \"$@\"; do\n  case \"$arg\" in\n    --pgdata=*) pgdata=\"${{arg#--pgdata=}}\" ;;\n  esac\ndone\nmkdir -p \"$pgdata\"\nchmod 0700 \"$pgdata\"\nprintf '%s\\n' '{major_version}' > \"$pgdata/PG_VERSION\"\n: > \"$pgdata/postgresql.conf\"\n"
        ),
    );
    write_executable(
        &runtime_dir.join("postgres/bin/postgres"),
        &format!(
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo 'postgres (PostgreSQL) {major_version}.2'\n  exit 0\nfi\ntrap 'exit 0' TERM INT\nwhile :; do sleep 1; done\n"
        ),
    );
    write_executable(
        &runtime_dir.join("postgres/bin/pg_dump"),
        "#!/bin/sh\nprintf 'CREATE TABLE public.demo (id int);\\nCOPY public.demo (id) FROM stdin;\\n1\\n\\\\.\\n'\n",
    );
    write_executable(
        &runtime_dir.join("bin/exec-api"),
        r#"#!/usr/bin/env python3
import http.server, json, os, signal, socketserver, sys, tempfile

token_file = os.environ["EXEC_OSS_TOKEN_FILE"]
ep_file = os.environ["EXEC_OSS_API_ENDPOINT_FILE"]
epoch = int(os.environ["EXEC_OSS_SUPERVISOR_EPOCH"])

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        expected = "Bearer " + open(token_file).read().strip()
        if self.headers.get("Authorization") != expected:
            self.send_response(401); self.end_headers(); return
        if self.path == "/v1/orchestration/settings":
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b"{}"); return
        self.send_response(404); self.end_headers()

srv = socketserver.TCPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(ep_file))
with os.fdopen(fd, "w") as f:
    os.fchmod(f.fileno(), 0o600)
    json.dump({"url": f"http://127.0.0.1:{port}", "pid": os.getpid(), "epoch": epoch}, f)
os.replace(tmp, ep_file)
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
srv.serve_forever()
"#,
    );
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
    reap_verified_stale_postmaster(pgdata.path()).unwrap();
    assert!(
        !pid_file.exists(),
        "unverified stale postmaster.pid is cleaned without signalling"
    );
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
    let replayed = Arc::new(AtomicBool::new(false));
    spawn_fake_pg_wire(sock_dir, stop_pg_wire.clone(), replayed.clone());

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

    // Simulate exec-api crash and verify zero-polling supervisor restarts it with epoch = 2.
    unsafe {
        libc::kill(ep1.pid as i32, libc::SIGKILL);
    }
    let deadline = Instant::now() + Duration::from_secs(6);
    let ep2 = loop {
        if let Ok((rec, _)) = read_validated_endpoint(&ep_path) {
            if rec.epoch >= 2 && rec.pid != ep1.pid {
                break rec;
            }
        }
        assert!(
            Instant::now() < deadline,
            "exec-api did not restart on new epoch"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(ep2.epoch, 2);

    // Clean shutdown writes backups/oss-postgres.sql and removes endpoint file.
    handle.shutdown();
    let backup_sql = data_root.join("backups/oss-postgres.sql");
    assert!(backup_sql.is_file());
    assert_eq!(
        fs::symlink_metadata(&backup_sql)
            .unwrap()
            .permissions()
            .mode()
            & 0o077,
        0
    );

    // Upgrade bundled Postgres major version 16 -> 17 and verify PGDATA migration + backup replay.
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
    assert!(replayed.load(Ordering::Acquire));
    handle2.shutdown();
    stop_pg_wire.store(true, Ordering::Release);
    rt.shutdown_timeout(Duration::from_secs(2));
}
